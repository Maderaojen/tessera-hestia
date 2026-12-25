import { describe, expect, it, vi } from 'vitest';
import { readHestiaNotice } from '../../../src/contract/hestiaNotice.js';
import { SESSION_MESSAGE_LIMITS } from '../../../src/contract/sessionMention.js';
import { createSessionMention, emptyRelayState, RelayError, type RelayState, type SessionMentionDeps } from '../../../src/extensions/session-mention/service.js';

// Calling another session: what an `@`
// tells the LLM, a message queued and typed into the other CLI only once it
// is idle, read back and typed once more if it didn't arrive, and two
// sessions stopped after three round trips on their own.

const SESSIONS = {
  a: { id: 'a', name: '登入修正', project: 'Hestia' },
  b: { id: 'b', name: '測試整理', project: 'Hestia' },
};

function setup(overrides: Partial<SessionMentionDeps> = {}) {
  let state: RelayState = emptyRelayState();
  let clock = Date.parse('2026-11-09T10:00:00.000Z');
  let idle = true;
  let ids = 0;
  const typed: { to: string; text: string }[] = [];
  const files = new Map<string, string>();
  const limits: string[] = [];
  let arrived: 'exact' | 'missing' = 'exact';
  const deps: SessionMentionDeps = {
    now: () => new Date(clock),
    newId: () => `m${++ids}`,
    command: 'hestia-dev',
    load: async () => structuredClone(state),
    save: async (next) => { state = structuredClone(next); },
    session: async (id) => SESSIONS[id as keyof typeof SESSIONS] ?? null,
    writeMessage: async (id, body) => { files.set(id, body); return `/state/session-mention/${id}.md`; },
    ready: async (id) => (id in SESSIONS ? idle : null),
    send: async (to, text) => { typed.push({ to, text }); return { status: 'sent' }; },
    delivered: async () => arrived,
    notifyLimit: (x, y) => { limits.push(`${x.name}|${y.name}`); },
    ...overrides,
  };
  const service = createSessionMention(deps);
  return {
    service, typed, files, limits,
    state: () => state,
    later: (ms: number) => { clock += ms; },
    busy: (value: boolean) => { idle = !value; },
    arrives: (value: 'exact' | 'missing') => { arrived = value; },
  };
}

describe('session mention', () => {
  it("tells the LLM the other session's fixed id and the command, for looking and for passing a message", async () => {
    const { service } = setup();
    const look = await service.mention({ from: 'a', to: 'b', mode: 'look' });
    expect(look).toContain('「測試整理」');
    expect(look).toContain('`b`');
    expect(look).toContain('hestia-dev agent read b --last 3');
    const tell = await service.mention({ from: 'a', to: 'b', mode: 'tell' });
    expect(tell).toContain('hestia-dev agent tell b --text');
  });

  it("refuses a session that isn't there, and a session messaging itself", async () => {
    const { service } = setup();
    await expect(service.mention({ from: 'a', to: 'gone', mode: 'look' })).rejects.toMatchObject({ code: 'relay_target_not_found' });
    await expect(service.queue({ from: 'a', to: 'a', text: 'hi' })).rejects.toMatchObject({ code: 'relay_same_session' });
    await expect(service.queue({ from: 'a', to: 'b', text: 'x'.repeat(SESSION_MESSAGE_LIMITS.maxChars + 1) })).rejects.toBeInstanceOf(RelayError);
  });

  it('types one line pointing at the message only once the other CLI is idle, marked as not typed by the user', async () => {
    const { service, typed, files, busy, later, state } = setup();
    busy(true);
    await service.queue({ from: 'a', to: 'b', text: '測試跑完了嗎？\n第二行' });
    await service.advance();
    expect(typed).toEqual([]);
    busy(false);
    await service.advance();
    expect(typed).toHaveLength(1);
    expect(typed[0]!.to).toBe('b');
    expect(typed[0]!.text).toContain('不是使用者打的字');
    expect(typed[0]!.text).toContain('/state/session-mention/m1.md');
    expect(typed[0]!.text).not.toContain('\n');
    // Tagged as passed on by Hestia: the chat shows it apart from the user's words, with whose it is.
    expect(readHestiaNotice(typed[0]!.text)).toMatchObject({ kind: 'session.message', params: { name: '登入修正' } });
    const body = files.get('m1')!;
    expect(body).toContain('測試跑完了嗎？\n第二行');
    expect(body).toContain('核准、權限');
    expect(body).toContain('hestia-dev agent tell a');
    later(4_000);
    await service.advance();
    expect(state().messages).toEqual([]);
  });

  it("types it again once when it didn't arrive, then gives up (and says so to the sender)", async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { service, typed, later, arrives, state } = setup();
    arrives('missing');
    await service.queue({ from: 'a', to: 'b', text: 'hi' });
    await service.advance();
    later(31_000);
    await service.advance();
    await service.advance();
    expect(typed).toHaveLength(2);
    later(31_000);
    await service.advance();
    expect(state().messages.map((each) => [each.from, each.to])).toEqual([['hestia', 'a']]);
    warned.mockRestore();
  });

  it('stops two sessions after three round trips on their own, tells the user once; an @ 傳話 or an hour of quiet starts afresh', async () => {
    const { service, limits, later } = setup();
    for (let i = 0; i < SESSION_MESSAGE_LIMITS.perExchange; i += 1) await service.queue({ from: i % 2 ? 'b' : 'a', to: i % 2 ? 'a' : 'b', text: `#${i}` });
    await expect(service.queue({ from: 'a', to: 'b', text: 'again' })).rejects.toMatchObject({ code: 'relay_limit' });
    await expect(service.queue({ from: 'b', to: 'a', text: 'again' })).rejects.toMatchObject({ code: 'relay_limit' });
    expect(limits).toEqual(['登入修正|測試整理']);
    await service.mention({ from: 'a', to: 'b', mode: 'tell' });
    await expect(service.queue({ from: 'a', to: 'b', text: 'fresh' })).resolves.toMatchObject({ id: expect.any(String) });
    for (let i = 1; i < SESSION_MESSAGE_LIMITS.perExchange; i += 1) await service.queue({ from: 'a', to: 'b', text: `#${i}` });
    later(SESSION_MESSAGE_LIMITS.exchangeQuietMs + 1);
    await expect(service.queue({ from: 'a', to: 'b', text: 'after a quiet hour' })).resolves.toBeTruthy();
  });

  it('drops what is queued for a session that is gone', async () => {
    const gone = setup({ ready: async () => null });
    await gone.service.queue({ from: 'a', to: 'b', text: 'hi' });
    await gone.service.advance();
    expect(gone.state().messages).toEqual([]);
    expect(gone.typed).toEqual([]);
  });

  // 重送只算一次 (ADR 0123, 工單 Q-T1366): `agent tell` run again — it timed out, the LLM wasn't sure — is the same message.
  describe('the same message sent again', () => {
    it('is the one queued: answered already with its id, typed in once, counted once', async () => {
      const { service, typed, files, state } = setup();
      expect(await service.queue({ from: 'a', to: 'b', text: '測試跑完了嗎？' })).toEqual({ id: 'm1' });
      expect(await service.queue({ from: 'a', to: 'b', text: '  測試跑完了嗎？\n' })).toEqual({ id: 'm1', already: true });
      await service.advance();
      expect(typed).toHaveLength(1);
      expect(files.size).toBe(1);
      expect(Object.values(state().exchanges)).toEqual([expect.objectContaining({ count: 1 })]);
    });

    it('once typed in and read back, again within the window: still already, not typed twice; after it, a new message', async () => {
      const { service, typed, later } = setup();
      await service.queue({ from: 'a', to: 'b', text: 'hi' });
      await service.advance();
      later(4_000);
      await service.advance();
      expect(await service.queue({ from: 'a', to: 'b', text: 'hi' })).toEqual({ id: 'm1', already: true });
      await service.advance();
      expect(typed).toHaveLength(1);
      later(SESSION_MESSAGE_LIMITS.repeatWithinMs);
      expect(await service.queue({ from: 'a', to: 'b', text: 'hi' })).toEqual({ id: 'm2' });
    });

    it('another text, or the other way round, is a message of its own', async () => {
      const { service } = setup();
      await service.queue({ from: 'a', to: 'b', text: 'hi' });
      expect(await service.queue({ from: 'a', to: 'b', text: 'hi again' })).toEqual({ id: 'm2' });
      expect(await service.queue({ from: 'b', to: 'a', text: 'hi' })).toEqual({ id: 'm3' });
    });

    it("Hestia's own word with the same tag still queued is the one queued", async () => {
      const { service, typed, busy } = setup();
      busy(true);
      expect(await service.relay({ to: 'b', text: '工作區好了', tag: 'ledger.worktree:p1:t1' })).toEqual({ id: 'm1' });
      expect(await service.relay({ to: 'b', text: '工作區好了', tag: 'ledger.worktree:p1:t1' })).toEqual({ id: 'm1', already: true });
      busy(false);
      await service.advance();
      expect(typed).toHaveLength(1);
    });
  });

  // 不吞錯 (ADR 0123 E): a message that never arrived is said to the session that sent it, with its fixed code.
  describe('a message dropped', () => {
    it('is told to the session that sent it, as Hestia, with relay_dropped and why; logged with the code', async () => {
      const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { service, typed, later, arrives } = setup();
      arrives('missing');
      await service.queue({ from: 'a', to: 'b', text: 'hi' });
      for (let round = 0; round < 6; round += 1) {
        await service.advance();
        later(40_000);
      }
      const back = typed.filter((each) => each.to === 'a');
      expect(back).toHaveLength(1);
      expect(readHestiaNotice(back[0]!.text)).toMatchObject({ kind: 'session.undelivered', params: { name: '測試整理', code: 'relay_dropped', reason: 'not_delivered' } });
      expect(back[0]!.text).toContain('b');
      expect(warned.mock.calls.some((call) => String(call[0]).includes('relay_dropped'))).toBe(true);
      warned.mockRestore();
    });

    it('for a session gone, told to the sender still there; a sender gone too is told nothing', async () => {
      const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const one = setup({ ready: async (id) => (id === 'a' ? true : null) });
      await one.service.queue({ from: 'a', to: 'b', text: 'hi' });
      await one.service.advance();
      await one.service.advance();
      expect(one.typed.map((each) => [each.to, readHestiaNotice(each.text)?.params.reason])).toEqual([['a', 'gone']]);
      const both = setup({ ready: async () => null });
      await both.service.queue({ from: 'a', to: 'b', text: 'hi' });
      await both.service.advance();
      expect(both.state().messages).toEqual([]);
      warned.mockRestore();
    });
  });

  describe("Hestia's own words (ModuleHost.sessions.relay, ADR 0107)", () => {
    const settledInto = () => {
      const settled: unknown[] = [];
      return { settled, deps: { settled: (one: unknown) => { settled.push(one); } } as Partial<SessionMentionDeps> };
    };

    it('types the one line as given once the CLI is idle, counts in no exchange, and says it arrived with its tag', async () => {
      const told = settledInto();
      const { service, typed, files, busy, later, state } = setup(told.deps);
      busy(true);
      await service.relay({ to: 'b', text: '工作區好了\n去那裡', tag: 'ledger.worktree:p1:t1' });
      await service.advance();
      expect(typed).toEqual([]);
      busy(false);
      await service.advance();
      expect(typed).toEqual([{ to: 'b', text: '工作區好了 去那裡' }]);
      expect(files.size).toBe(0);
      expect(state().exchanges).toEqual({});
      later(5_000);
      await service.advance();
      expect(state().messages).toEqual([]);
      expect(told.settled).toEqual([{ id: 'm1', tag: 'ledger.worktree:p1:t1', to: 'b', outcome: 'delivered' }]);
    });

    it('refuses a session that is not there', async () => {
      const { service } = setup();
      await expect(service.relay({ to: 'gone', text: 'x', tag: 't' })).rejects.toMatchObject({ code: 'relay_target_not_found' });
    });

    it('drops it, and says so, once its CLI has stayed ended as long as asked; a CLI back in time keeps it', async () => {
      const told = settledInto();
      let running = false;
      const { service, typed, busy, later, state } = setup({ ...told.deps, running: async () => running });
      busy(true);
      await service.relay({ to: 'b', text: '工作區好了', tag: 'ledger.worktree:p1:t1', endedAfterMs: 60_000 });
      await service.advance();
      later(30_000);
      running = true;
      await service.advance();
      expect(state().messages).toHaveLength(1);
      running = false;
      await service.advance();
      later(59_000);
      await service.advance();
      expect(state().messages).toHaveLength(1);
      later(1_000);
      await service.advance();
      expect(state().messages).toEqual([]);
      expect(typed).toEqual([]);
      expect(told.settled).toEqual([{ id: 'm1', tag: 'ledger.worktree:p1:t1', to: 'b', outcome: 'dropped', reason: 'ended' }]);
    });

    it('says it was dropped when the session is gone, or it never arrived', async () => {
      const gone = settledInto();
      let there = true;
      const first = setup({ ...gone.deps, ready: async () => (there ? false : null) });
      await first.service.relay({ to: 'b', text: 'x', tag: 'tag-1' });
      there = false;
      await first.service.advance();
      expect(gone.settled).toEqual([{ id: 'm1', tag: 'tag-1', to: 'b', outcome: 'dropped', reason: 'gone' }]);

      const lost = settledInto();
      const second = setup(lost.deps);
      second.arrives('missing');
      await second.service.relay({ to: 'b', text: 'x', tag: 'tag-2' });
      for (let round = 0; round < 6; round += 1) {
        await second.service.advance();
        second.later(40_000);
      }
      expect(lost.settled).toEqual([{ id: 'm1', tag: 'tag-2', to: 'b', outcome: 'dropped', reason: 'not_delivered' }]);
    });
  });
});
