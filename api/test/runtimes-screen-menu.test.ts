import { describe, expect, it, vi } from 'vitest';
import { answerMenu, readMenu, type MenuSpec } from '../src/runtimes/startup-prompt-menu.js';
import type { StartupChoice } from '../src/runtimes/types.js';

// How any launch-screen menu is read and answered (startup-prompt-menu.ts),
// on a made-up two-way menu; each CLI's own menus are checked against
// captures in runtimes-launch-screen.test.ts.

// ---------- the shared menu rules, once ----------

const spec: MenuSpec<StartupChoice> = {
  question: /Trust here\?/,
  options: [{ choice: 'trust', labels: ['Yes', 'Yes, proceed'] }, { choice: 'decline', labels: ['No'] }],
  cursor: ['❯', '>'],
  hints: /enter to confirm/i,
};
const menu = (selected: 'trust' | 'decline' | null, order: 'trust-first' | 'decline-first' = 'trust-first') => {
  const yes = `${selected === 'trust' ? '❯ ' : '  '}1. Yes`;
  const no = `${selected === 'decline' ? '❯ ' : '  '}2. No`;
  return ['  Trust here? It can run code.', '', ...(order === 'trust-first' ? [yes, no] : [no, yes]), '', '  Enter to confirm', ''].join('\n');
};

describe('readMenu', () => {
  it('reads the option under the cursor and the options in screen order', () => {
    expect(readMenu(menu('trust'), spec)).toEqual({ selected: 'trust', options: ['trust', 'decline'] });
    expect(readMenu(menu('decline', 'decline-first'), spec)).toEqual({ selected: 'decline', options: ['decline', 'trust'] });
  });

  it('reports an unreadable cursor rather than guessing', () => {
    expect(readMenu(menu(null), spec)).toMatchObject({ selected: null });
  });

  it('reads only the live prompt, not one an earlier launch left above it', () => {
    expect(readMenu(`${menu('decline')}\n$ \n${menu('trust')}`, spec)).toMatchObject({ selected: 'trust' });
  });

  it('is gone once anything but key hints or a right-aligned status bar follows it', () => {
    const statusBar = `${' '.repeat(60)}mode · model`;
    expect(readMenu(`${menu('trust')}\n${statusBar}\n`, spec)).toMatchObject({ selected: 'trust' });
    expect(readMenu(`${menu('trust')}\n> \n──────\n${statusBar}`, spec)).toBeNull();
    expect(readMenu(`${menu('decline')}\ndev@host:/work$ `, spec)).toBeNull();
  });

  it('needs the question and both answers', () => {
    expect(readMenu('❯ 1. Yes\n  2. No\n', spec)).toBeNull();
    expect(readMenu('it asked: Trust here?\n❯ No\n', spec)).toBeNull();
    expect(readMenu('> Trust here? is what it asked', spec)).toBeNull();
  });
});

describe('answerMenu', () => {
  // A menu that moves its cursor like the real one: `wraps` or stops at the ends.
  function terminal(start: 'trust' | 'decline', opts: { order?: 'trust-first' | 'decline-first'; wraps?: boolean; frozen?: boolean } = {}) {
    const order = opts.order === 'decline-first' ? ['decline', 'trust'] as const : ['trust', 'decline'] as const;
    let at = order.indexOf(start);
    const keys: string[] = [];
    return {
      keys,
      term: {
        capture: vi.fn(async () => menu(order[at]!, opts.order)),
        sendKey: vi.fn(async (key: 'Up' | 'Down' | 'Enter') => {
          keys.push(key);
          if (opts.frozen || key === 'Enter') return;
          const next = at + (key === 'Down' ? 1 : -1);
          at = opts.wraps ? (next + order.length) % order.length : Math.min(Math.max(next, 0), order.length - 1);
        }),
        sleep: async () => undefined,
      },
    };
  }
  const read = (pane: string) => readMenu(pane, spec);

  it('confirms at once when the wanted option is already selected', async () => {
    const { term, keys } = terminal('trust');
    expect(await answerMenu(term, read, 'trust')).toBe('answered');
    expect(keys).toEqual(['Enter']);
  });

  it('moves toward the wanted option, so a menu that does not wrap is answered either way', async () => {
    for (const [start, choice, order, key] of [
      ['trust', 'decline', 'trust-first', 'Down'],
      ['decline', 'trust', 'trust-first', 'Up'],
      ['decline', 'trust', 'decline-first', 'Down'],
      ['trust', 'decline', 'decline-first', 'Up'],
    ] as const) {
      const { term, keys } = terminal(start, { order, wraps: false });
      expect(await answerMenu(term, read, choice)).toBe('answered');
      expect(keys).toEqual([key, 'Enter']);
    }
  });

  it('never presses Enter when the selection cannot be confirmed', async () => {
    const frozen = terminal('trust', { frozen: true });
    expect(await answerMenu(frozen.term, read, 'decline')).toBe('unsure');
    expect(frozen.keys).not.toContain('Enter');

    const unreadable = { capture: async () => menu(null), sendKey: vi.fn(async () => undefined) };
    expect(await answerMenu(unreadable, read, 'trust')).toBe('unsure');
    expect(unreadable.sendKey).not.toHaveBeenCalled();
  });

  it('reports a prompt that is not on screen without sending anything', async () => {
    const gone = { capture: async () => '> \n? for shortcuts', sendKey: vi.fn(async () => undefined) };
    expect(await answerMenu(gone, read, 'trust')).toBe('not_shown');
    expect(gone.sendKey).not.toHaveBeenCalled();
  });
});
