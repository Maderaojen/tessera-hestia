import { describe, expect, it } from 'vitest';
import { sessionCommand, type SessionDeps } from '../../src/cli/session.js';
import { inLocale } from '../../src/i18n/index.js';

class Failed extends Error {}

const SESSIONS = [
  { id: 's1', tmuxName: 'hestia-1', cwd: '/work/hestia', projectId: 'p1', alias: '登入修正', activity: 'idle', lastActivityAt: '2026-11-08T08:00:00.000Z' },
  { id: 's2', tmuxName: 'hestia-2', cwd: '/work/hestia', projectId: 'p1', alias: null, autoTitle: 'Login page redesign', activity: 'busy', lastActivityAt: '2026-11-08T09:00:00.000Z' },
  { id: 's3', tmuxName: 'hestia-3', cwd: '/work/notes', projectId: 'p2', alias: null, sessionNumber: 2, activity: 'ended', lastActivityAt: '2026-11-07T09:00:00.000Z' },
];
const PROJECTS = { projects: [{ id: 'p1', name: 'Hestia' }, { id: 'p2', name: 'Notes' }] };

function deps() {
  const logs: string[] = [];
  const value: SessionDeps = {
    api: async <T>(route: string) => {
      if (route === '/sessions') return SESSIONS as T;
      if (route === '/projects') return PROJECTS as T;
      throw new Failed(`no route ${route}`);
    },
    fail: (message: string) => { throw new Failed(message); },
    log: (text) => logs.push(text),
    commandName: 'hestia-dev',
  };
  return { value, logs };
}

describe('hestia session find', () => {
  it('lists the sessions whose name has every word, most recently active first, and how to read one', async () => {
    const { value, logs } = deps();
    await inLocale('zh-TW', () => sessionCommand(['find', 'hestia'], value));
    expect(logs).toEqual([
      's2  Login page redesign（Hestia，工作中）',
      's1  登入修正（Hestia，閒置）',
      '讀它的對話：hestia-dev agent read s2',
    ]);
  });

  it('matches words ignoring case, and the name the app makes for an unnamed one', async () => {
    const { value, logs } = deps();
    await inLocale('en-US', () => sessionCommand(['find', 'notes', '#2'], value));
    expect(logs).toEqual(['s3  Notes #2 (Notes, ended)', 'Read its conversation: hestia-dev agent read s3']);
    logs.length = 0;
    await inLocale('en-US', () => sessionCommand(['find', 'LOGIN', 'page'], value));
    expect(logs[0]).toBe('s2  Login page redesign (Hestia, working)');
  });

  it('says when none matches', async () => {
    const { value, logs } = deps();
    await inLocale('zh-TW', () => sessionCommand(['find', '沒有這個'], value));
    expect(logs).toEqual(['沒有名稱含「沒有這個」的工作階段。']);
  });

  it('shows its usage, under this install\'s name, without words', async () => {
    const { value } = deps();
    await expect(sessionCommand(['find'], value)).rejects.toThrow('usage: hestia-dev session find');
    await expect(sessionCommand(['list'], value)).rejects.toThrow('usage: hestia-dev session find');
  });
});

describe('hestia agent tell', () => {
  it('passes a message from the session it runs in, given exactly one way', async () => {
    const { parseSendArgs } = await import('../../src/cli/session.js');
    expect(parseSendArgs(['s2', '--text', 'hi'])).toEqual({ to: 's2', text: 'hi' });
    expect(parseSendArgs(['s2', '--file', '/tmp/m.md'])).toEqual({ to: 's2', file: '/tmp/m.md' });
    expect(typeof parseSendArgs(['s2'])).toBe('string');
    expect(typeof parseSendArgs(['s2', '--text', 'a', '--file', 'b'])).toBe('string');
    expect(typeof parseSendArgs(['--text', 'a'])).toBe('string');

    const posted: unknown[] = [];
    const logs: string[] = [];
    await inLocale('zh-TW', () => sessionCommand(['send', 's2', '--text', '測試跑完了嗎'], {
      api: async <T>(route: string, init?: { method?: string; body?: unknown }) => {
        if (route === '/sessions') return SESSIONS as T;
        posted.push({ route, ...init });
        return { id: 'm1', queued: true } as T;
      },
      tmuxName: () => 'hestia-1',
      fail: (message) => { throw new Failed(message); },
      log: (text) => logs.push(text),
      commandName: 'hestia-dev',
    }));
    expect(posted).toEqual([{ route: '/session-mention/messages', method: 'POST', body: { fromSessionId: 's1', toSessionId: 's2', text: '測試跑完了嗎' } }]);
    expect(logs[0]).toContain('Login page redesign');
  });

  it('says a message sent again was sent already, not twice (ADR 0123)', async () => {
    const logs: string[] = [];
    await sessionCommand(['send', 's2', '--text', '測試跑完了嗎'], {
      api: async <T>(route: string) => (route === '/sessions' ? SESSIONS : { id: 'm1', queued: true, already: true }) as T,
      tmuxName: () => 'hestia-1',
      fail: (message) => { throw new Failed(message); },
      log: (text) => logs.push(text),
      commandName: 'hestia-dev',
    });
    expect(logs[0]).toContain('Login page redesign');
    expect(logs[0]).toMatch(/已經傳給|already sent/);
  });

  it("won't send from outside a session Hestia opened", async () => {
    await expect(sessionCommand(['send', 's2', '--text', 'hi'], {
      api: async <T>() => SESSIONS as T,
      tmuxName: () => null,
      fail: (message) => { throw new Failed(message); },
      log: () => {},
      commandName: 'hestia',
    })).rejects.toBeInstanceOf(Failed);
  });
});
