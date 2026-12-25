import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CLAUDE_USAGE_ARGS, parseClaudeUsage, probeClaude, type ClaudeRun } from '../../src/account-readers/claude.js';
import type { AccountRef } from '../../src/account-readers/types.js';

// Fixtures: `claude -p /usage --output-format json`, real captures of
// 2026-12-24 (ids replaced, what the account worked on cut short); the
// .txt ones are what the CLI's own panel draws (2.1.281, 2.1.330).
const fixture = (name: string) => readFile(path.join(import.meta.dirname, 'fixtures', name), 'utf8');
const NOW = new Date('2026-12-24T10:30:00Z');

const account: AccountRef = {
  id: 'janus:claude:claude-work', provider: 'claude', name: 'claude-work', source: 'janus',
  home: '/nonexistent/claude-work', launch: ['/usr/bin/janus', 'run', 'claude-work'], env: {}, unsetEnv: [],
};

/** A CLI answering /usage with `usage` and its sign-in question with `signIn`; an Error is thrown. */
function cli(usage: string | Error, signIn: object | Error = new Error('not asked')): { run: ClaudeRun; asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    run: async (args) => {
      asked.push(args.join(' '));
      const answer = args[0] === '-p' ? usage : signIn;
      if (answer instanceof Error) throw answer;
      return typeof answer === 'string' ? answer : JSON.stringify(answer);
    },
  };
}
const says = (result: string) => JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result });
const SUBSCRIBED = { loggedIn: true, authMethod: 'claude.ai' };

describe('parseClaudeUsage', () => {
  it('reads the three-line panel form of older versions (reset times, per-model windows)', async () => {
    const windows = parseClaudeUsage(await fixture('claude-usage.2.1.330.txt'), new Date('2026-11-22T18:00:00Z'));
    expect(windows.map((w) => [w.id, w.usedPercent, w.resetsAt])).toEqual([
      ['five_hour', 14, '2026-11-22T20:59:00.000Z'],
      ['seven_day', 77, '2026-11-27T21:59:00.000Z'],
      ['seven_day_fable', 68, '2026-11-27T21:59:00.000Z'],
    ]);
  });

  it('keeps an idle session window that has no reset line', async () => {
    const windows = parseClaudeUsage(await fixture('claude-usage-home.txt'), new Date('2026-09-24T06:20:00Z'));
    expect(windows[0]).toMatchObject({ id: 'five_hour', usedPercent: 0, resetsAt: null, resetsText: null });
    expect(windows[1]).toMatchObject({ id: 'seven_day', usedPercent: 42, resetsAt: '2026-09-25T21:59:00.000Z' });
  });

  it('accepts "% left", in either form', () => {
    for (const text of ['Current week (Sonnet only)\n████ 25% left\nResets Dec 30, 9am (UTC)', 'Current week (Sonnet only): 25% left · resets Dec 30, 9am (UTC)']) {
      expect(parseClaudeUsage(text, NOW)).toEqual([expect.objectContaining({ id: 'seven_day_sonnet', usedPercent: 75, resetsAt: '2026-12-30T09:00:00.000Z' })]);
    }
  });
});

describe('probeClaude', () => {
  it.each(['claude-usage-print.2.1.353.json', 'claude-usage-print.2.1.358.json'])('reads the windows from %s, asking nothing else', async (name) => {
    const { run, asked } = cli(await fixture(name));
    const status = await probeClaude(account, { run, now: () => NOW });
    expect(status).toMatchObject({ state: 'ok', method: 'claude-cli-usage', error: null, problem: null });
    expect(status.windows.map((w) => [w.id, w.usedPercent, w.resetsAt])).toEqual([
      ['five_hour', 17, '2026-12-24T10:50:00.000Z'],
      ['seven_day', 43, '2026-12-25T22:00:00.000Z'],
      ['seven_day_fable', 0, '2026-12-25T22:00:00.000Z'],
    ]);
    expect(asked).toEqual([CLAUDE_USAGE_ARGS.join(' ')]);
  });

  it('is signed out when the CLI says so: /usage alone answers with an empty cost', async () => {
    const { run } = cli(await fixture('claude-usage-print-signed-out.2.1.358.json'), { loggedIn: false, authMethod: 'none' });
    expect(await probeClaude(account, { run, now: () => NOW })).toMatchObject({ state: 'unauthenticated', problem: { code: 'signed_out' } });
  });

  it('has no quota with an API key', async () => {
    const { run } = cli(await fixture('claude-usage-print-signed-out.2.1.358.json'), { loggedIn: true, authMethod: 'api_key' });
    expect(await probeClaude(account, { run, now: () => NOW })).toMatchObject({ state: 'unsupported', problem: { code: 'no_quota' } });
  });

  it('tells numbers in a form it can\'t read from an answer without any', async () => {
    const code = async (usage: string) => (await probeClaude(account, { run: cli(usage, SUBSCRIBED).run, now: () => NOW })).problem?.code;
    expect(await code(says('Session limit → 17% (renews in 20m)'))).toBe('unreadable');
    expect(await code(says('Current week (Fable): 0% used'))).toBe('unreadable'); // the account's own windows missed
    expect(await code('Welcome to Claude Code!')).toBe('unreadable');
    expect(await code(says('Usage is not available right now'))).toBe('no_answer');
  });

  it('says why a run failed: no CLI, out of time, or its own last words', async () => {
    const failed = async (error: object) => {
      const { state, problem, error: said } = await probeClaude(account, { run: cli(Object.assign(new Error('Command failed: janus run'), error)).run, now: () => NOW });
      return [state, problem?.code, said];
    };
    expect(await failed({ code: 'ENOENT' })).toEqual(['not_installed', 'not_installed', 'Command failed: janus run']);
    expect(await failed({ killed: true })).toEqual(['error', 'timed_out', 'Command failed: janus run']);
    expect(await failed({ code: 1, stderr: 'warning\nAPI Error: overloaded\n' })).toEqual(['error', 'no_answer', 'API Error: overloaded']);
  });
});
