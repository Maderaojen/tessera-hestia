// 測試：`hestia agent` 一組指令（找、開新的、交代、讀、狀態、審、停、交付）轉給原本的做法，說明只有一份（cli/agent.ts、agent-commands/help.ts）
import { describe, expect, it } from 'vitest';
import { readModuleCliAnswer } from '../../src/cli/modules.js';
import { agentCommand, readTicketWorkspace, type AgentDeps, type TicketWorkspace } from '../../src/cli/agent.js';
import { AGENT_COMMANDS, agentHelp } from '../../src/agent-commands/help.js';
import { hestiaUsage } from '../../src/cli/help.js';
import { inLocale } from '../../src/i18n/index.js';

class Failed extends Error {}

const turn = (index: number) => ({ index, user: { text: `question ${index}`, at: '2026-11-15T09:00:00.000Z' }, assistant: { text: `answer ${index}`, at: null } });

const SESSIONS = [
  { id: 'me', tmuxName: 'hestia-me', cwd: '/work/hestia', projectId: 'p1', alias: '發起的', activity: 'busy', agentState: { state: 'working', source: 'hook' } },
  { id: 'kid', tmuxName: 'hestia-kid', cwd: '/work/hestia', projectId: 'p1', alias: '被指派的', activity: 'idle', agentState: { state: 'done', source: 'transcript' } },
  { id: 'old', tmuxName: 'hestia-old', cwd: '/work/notes', projectId: 'p2', alias: '舊的', activity: 'ended' },
];

const DELEGATION = {
  id: 'd1', state: 'working', stateReason: null, stateDetail: null, title: '加上 --json', initiator: 'llm', profileLabel: 'Codex', depth: 1,
  parentSessionId: 'me', childSessionId: 'kid', workspace: { path: '/work/hestia', branch: null, baseCommit: null }, briefFile: '/work/hestia/.hestia/delegations/d1/brief.md',
};

type Call = { route: string; method: string; body?: unknown };

function deps(patch: Partial<AgentDeps> & { workspace?: TicketWorkspace } = {}) {
  const calls: Call[] = [];
  const logs: string[] = [];
  const tickets: string[] = [];
  const routes: Record<string, unknown> = {
    '/sessions': SESSIONS,
    '/projects': { projects: [{ id: 'p1', name: 'Hestia' }, { id: 'p2', name: 'Notes' }] },
    '/delegations': { delegations: [DELEGATION] },
    '/delegations/d1': { delegation: DELEGATION },
    '/delegations?session=me': { delegations: [DELEGATION] },
    '/sessions/kid': { id: 'kid', cwd: '/work/hestia', activeConversationId: 'c1', conversations: [{ id: 'c1' }] },
    '/sessions/kid/conversations/c1': { id: 'c1', provider: 'codex', runtimeId: 'codex-cli', launchProfile: null, turns: [turn(1), turn(2)] },
    '/sessions/me': { id: 'me', cwd: '/work/hestia', activeConversationId: 'c9', conversations: [{ id: 'c9' }] },
    '/sessions/me/conversations/c9': { id: 'c9', provider: 'claude', runtimeId: 'claude-code', launchProfile: null, turns: [turn(1)] },
  };
  const value: AgentDeps = {
    api: async <T>(route: string, init: { method?: string; body?: unknown } = {}) => {
      const method = init.method ?? 'GET';
      calls.push({ route, method, ...(init.body !== undefined ? { body: init.body } : {}) });
      if (method === 'POST' && route === '/delegations') return { delegation: { ...DELEGATION, id: 'd2', state: 'starting' } } as T;
      if (method === 'POST' && route.startsWith('/delegations/')) return { delegation: { ...DELEGATION, state: 'stopped' } } as T;
      if (method === 'POST' && route === '/session-mention/messages') return {} as T;
      if (!(route in routes)) throw new Failed(`no route ${method} ${route}`);
      return routes[route] as T;
    },
    fail: (message: string) => { throw new Failed(message); },
    env: {},
    tmuxName: () => 'hestia-me',
    readFile: async (file) => `from ${file}`,
    log: (text) => logs.push(text),
    now: () => new Date('2026-11-15T10:00:00.000Z'),
    commandName: 'hestia-dev',
    ticketWorkspace: async (id) => {
      tickets.push(id);
      return patch.workspace ?? { ok: true, path: '/work/hestia-worktrees/hestia-ticket-abc', branch: 'ticket/abc-agent-cli' };
    },
    ...patch,
  };
  return { value, calls, logs, tickets };
}

const posts = (calls: Call[]) => calls.filter((call) => call.method === 'POST');

describe('hestia agent: one description', () => {
  it('--help prints every command with its sentence, what an id is, handoffs, and the old names', async () => {
    const { value, logs } = deps();
    await inLocale('zh-TW', () => agentCommand(['--help'], value));
    expect(logs).toEqual([agentHelp('hestia-dev', 'zh-TW')]);
    for (const command of AGENT_COMMANDS) expect(logs[0]).toContain(`hestia-dev agent ${command.name}`);
    expect(logs[0]).toContain('子代理');
    expect(logs[0]).toContain('「交給…」');
    expect(logs[0]).toContain('hestia-dev session send → hestia-dev agent tell');
  });

  it('hestia --help teaches agent and lists delegate, session and conversation only as old names', () => {
    const usage = inLocale('en-US', () => hestiaUsage('hestia-dev'));
    expect(usage).toContain('hestia-dev agent new (--task <text>');
    expect(usage).toContain('Old names (still work, to be removed): hestia-dev session find → hestia-dev agent find');
    expect(usage).not.toMatch(/^ +hestia-dev (delegate|session|conversation) /m);
  });

  it('a command it doesn\'t have says so with agent\'s usage', async () => {
    const { value } = deps();
    await expect(inLocale('en-US', () => agentCommand(['fork'], value))).rejects.toThrow(/There is no "fork" command\.\nusage: hestia-dev agent find/);
  });
});

describe('hestia agent new', () => {
  it('starts a delegation from this tmux, in its own folder', async () => {
    const { value, calls, tickets } = deps();
    await inLocale('zh-TW', () => agentCommand(['new', '--task', '加上 --json', '--profile', 'native:codex'], value));
    expect(posts(calls)).toEqual([{ route: '/delegations', method: 'POST', body: { parentSessionId: 'me', task: '加上 --json', profileId: 'native:codex' } }]);
    expect(tickets).toEqual([]);
  });

  it('--ticket works in the ticket\'s workspace, asked of the ledger, never a worktree of its own', async () => {
    const { value, calls, logs, tickets } = deps();
    await inLocale('zh-TW', () => agentCommand(['new', '--ticket', '01a1-abc', '--task-file', 'task.md'], value));
    expect(tickets).toEqual(['01a1-abc']);
    expect(posts(calls)[0]?.body).toEqual({ parentSessionId: 'me', task: 'from task.md', cwd: '/work/hestia-worktrees/hestia-ticket-abc' });
    expect(logs.at(-1)).toBe('在工單的工作區裡做：/work/hestia-worktrees/hestia-ticket-abc（branch ticket/abc-agent-cli）');
    await expect(inLocale('zh-TW', () => agentCommand(['new', '--worktree', '--task', 'x'], value))).rejects.toThrow('--ticket <工單 id>');
  });

  it('says why when the ticket has no workspace, and starts nothing', async () => {
    const { value, calls } = deps({ workspace: { ok: false, message: 'ledger_worktree_limit：4 of 4 worktrees are open in this project' } });
    await expect(agentCommand(['new', '--ticket', 't', '--task', 'x'], value)).rejects.toThrow('ledger_worktree_limit');
    expect(posts(calls)).toEqual([]);
  });

  it('a ticket put in line is not a failure: it says its place, ends ok, and starts nothing yet (Q-T1352)', async () => {
    const queued = inLocale('zh-TW', () => readTicketWorkspace(readModuleCliAnswer(200, { stdout: '{"queued":true,"position":2}', exitCode: 0 })));
    const { value, calls, logs } = deps({ workspace: queued });
    await inLocale('zh-TW', () => agentCommand(['new', '--ticket', 't', '--task', 'x'], value));
    expect(logs.at(-1)).toContain('第 2 位');
    expect(posts(calls)).toEqual([]);
  });
});

describe('hestia agent tell, read, status', () => {
  it('tell takes a delegation\'s id for its delegate\'s session', async () => {
    const { value, calls } = deps();
    await inLocale('zh-TW', () => agentCommand(['tell', 'd1', '--text', '先跑測試'], value));
    expect(posts(calls)).toEqual([{ route: '/session-mention/messages', method: 'POST', body: { fromSessionId: 'me', toSessionId: 'kid', text: '先跑測試' } }]);
  });

  it('read says the agent\'s state in the one set first, then its conversation', async () => {
    const { value, logs } = deps();
    await inLocale('zh-TW', () => agentCommand(['read', 'd1', '--last', '1'], value));
    expect(logs[0]).toBe('被指派的（kid）：做完（CLI 的紀錄檔）');
    expect(logs[1]).toContain('question 2');
    expect(logs[1]).not.toContain('question 1');
  });

  it('read with no id is its own; an id that is neither says so', async () => {
    const { value, logs } = deps();
    await inLocale('en-US', () => agentCommand(['read'], value));
    expect(logs[0]).toBe('發起的 (me): working (the CLI\'s hook)');
    await expect(inLocale('en-US', () => agentCommand(['read', 'nope'], value))).rejects.toThrow('No session or delegation has the id "nope".');
  });

  it('status of a session is its state; of a delegation, the delegation and its delegate\'s state', async () => {
    const { value, logs } = deps();
    await inLocale('zh-TW', () => agentCommand(['status', 'old'], value));
    expect(logs).toEqual(['舊的（old）：CLI 沒有在跑（已結束）']);
    logs.length = 0;
    await inLocale('zh-TW', () => agentCommand(['status', 'd1'], value));
    expect(logs[0]).toContain('d1  working  加上 --json');
    expect(logs.at(-1)).toBe('  被指派的（kid）：做完（CLI 的紀錄檔）');
  });

  it('find lists sessions and points at agent read', async () => {
    const { value, logs } = deps();
    await inLocale('zh-TW', () => agentCommand(['find', 'hestia'], value));
    expect(logs.at(-1)).toMatch(/^讀它的對話：hestia-dev agent read (me|kid)$/);
  });
});

describe('hestia agent review, stop, done', () => {
  it('run the delegation\'s own steps, a wrong call shown agent\'s usage', async () => {
    const { value, calls } = deps();
    await inLocale('zh-TW', () => agentCommand(['stop', 'd1'], value));
    expect(posts(calls)).toEqual([{ route: '/delegations/d1/stop', method: 'POST', body: { fromSessionId: 'me' } }]);
    await expect(agentCommand(['review', 'd1'], value)).rejects.toThrow(/--pass or --send-back\nusage: hestia-dev agent find/);
    await expect(agentCommand(['done'], value)).rejects.toThrow(/usage: hestia-dev agent find/);
  });
});

describe('the ledger\'s answer for --ticket', () => {
  it('reads the JSON line, and says anything else as it came', () => {
    expect(readTicketWorkspace(readModuleCliAnswer(200, { stdout: '{"path":"/w","branch":"ticket/x","reused":true}', exitCode: 0 }))).toEqual({ ok: true, path: '/w', branch: 'ticket/x' });
    expect(readTicketWorkspace(readModuleCliAnswer(200, { stdout: 'ledger_worktree_limit：full\n- a', exitCode: 1 }))).toEqual({ ok: false, message: 'ledger_worktree_limit：full\n- a' });
    expect(readTicketWorkspace(readModuleCliAnswer(200, { stdout: '工作區已開好', exitCode: 0 }))).toEqual({ ok: false, message: '工作區已開好' });
    expect(inLocale('en-US', () => readTicketWorkspace(readModuleCliAnswer(404, null)))).toEqual({ ok: false, message: 'This host has no tickets, so --ticket can\'t be used.' });
    expect(readTicketWorkspace(readModuleCliAnswer(401, { code: 'unauthorized', error: 'no token' }))).toEqual({ ok: false, message: 'unauthorized: no token' });
    // Every place taken: in line (ADR 0107), no agent started, said in words.
    const queued = readTicketWorkspace(readModuleCliAnswer(200, { stdout: '{"queued":true,"position":2}', exitCode: 0 }));
    expect(queued.ok).toBe(false);
    expect(!queued.ok && queued.message).toContain('第 2 位');
  });
});
