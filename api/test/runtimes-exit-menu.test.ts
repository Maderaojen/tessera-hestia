import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { claudeScreenShowsBackgroundWork, readClaudeExitConfirm } from '../src/runtimes/claude-exit-menu.js';
import { claudeCodeRuntime } from '../src/runtimes/claude-code.js';
import type { MoveInStrategy } from '../src/runtimes/types.js';

// Claude Code's question on /exit while background work runs: the user's
// real 2.1.309 pane (scrubbed) and an isolated 2.1.310 one.
const FIXTURES = path.join(import.meta.dirname, 'fixtures', 'exit-menus');
const fixture = (name: string) => readFileSync(path.join(FIXTURES, name), 'utf8');
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe('readClaudeExitConfirm', () => {
  it('2.1.309: three options, the cursor on the first, the work that would stop', () => {
    expect(readClaudeExitConfirm(fixture('claude.background-work.2.1.309.txt'))).toEqual({
      kind: 'recognised',
      options: [{ choice: 'stop', number: 1 }, { choice: 'background', number: 2 }, { choice: 'stay', number: 3 }],
      selected: 'stop',
      items: ['shell · npm run preview'],
    });
  });

  it('2.1.310: without "Move to background", the digits follow the options shown', () => {
    expect(readClaudeExitConfirm(fixture('claude.background-work.2.1.310.txt'))).toMatchObject({
      kind: 'recognised', options: [{ choice: 'stop', number: 1 }, { choice: 'stay', number: 2 }], items: ['shell · sleep 900'],
    });
  });

  it('anything it doesn\'t know is unrecognised; not the last thing on screen, or no question, is none', () => {
    const menu = fixture('claude.background-work.2.1.309.txt');
    expect(readClaudeExitConfirm(menu.replace('3. Stay', '3. Stay and keep going'))).toEqual({ kind: 'unrecognised' });
    expect(readClaudeExitConfirm(menu.replace('Enter to confirm · Esc to cancel', 'Enter to confirm · Esc to cancel\n\n❯ typed after'))).toBeNull();
    expect(readClaudeExitConfirm(fixture('claude.idle-shell-running.2.1.310.txt'))).toBeNull();
    expect(readClaudeExitConfirm(menu.replace('❯ 1. Exit and stop tasks', '  1. Exit and stop tasks'))).toMatchObject({ kind: 'recognised', selected: null });
  });
});

describe('background work at the idle input box', () => {
  it('the screen says so (2.1.309 the user\'s pane, 2.1.310), and not without it', () => {
    expect(claudeScreenShowsBackgroundWork(fixture('claude.idle-shell-running.2.1.309.txt'))).toBe(true);
    expect(claudeScreenShowsBackgroundWork(fixture('claude.idle-shell-running.2.1.310.txt'))).toBe(true);
    const plain = readFileSync(path.join(import.meta.dirname, 'fixtures', 'outside-panes', 'claude.idle-empty.2.1.310.txt'), 'utf8');
    expect(claudeScreenShowsBackgroundWork(plain)).toBe(false);
  });

  it('the strategy also reads the pid file\'s status "shell", and counts what the screen says', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'hestia-bg-'));
    dirs.push(root);
    const home = { profileId: 'native:claude', home: root, conversationRoot: path.join(root, 'projects') };
    mkdirSync(path.join(root, 'sessions'));
    const strategy = claudeCodeRuntime.moveIn as Extract<MoveInStrategy, { kind: 'resume' }>;
    const write = (status: string) => writeFileSync(path.join(root, 'sessions', '93839.json'), JSON.stringify({ pid: 93839, sessionId: '3e41685f-a7b8-4e00-9a5c-eed55ba41e87', cwd: '/w', kind: 'interactive', status }));
    write('shell');
    expect(await strategy.backgroundWork!({ pid: 93839, homes: [home], paneText: '' })).toEqual({ count: null });
    write('idle');
    expect(await strategy.backgroundWork!({ pid: 93839, homes: [home], paneText: '' })).toBeNull();
    expect(await strategy.backgroundWork!({ pid: 93839, homes: [home], paneText: fixture('claude.idle-shell-running.2.1.310.txt') })).toEqual({ count: 1 });
  });

  it('the driver knows the question for every flow that asks Claude to exit', () => {
    expect(claudeCodeRuntime.exitConfirm?.cancelKey).toBe('Escape');
    expect(claudeCodeRuntime.exitConfirm?.read(fixture('claude.background-work.2.1.310.txt'))?.kind).toBe('recognised');
  });
});
