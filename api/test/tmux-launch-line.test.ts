import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sendCommandLine, sttyReadsKeys } from '../src/multiplexer/tmux/launch-line.js';
import { useSessionSockets } from '../src/multiplexer/tmux/run.js';
import { endTmuxServer } from './support/tmux-server.js';

// A long launch line typed into a pane whose shell is still starting
// (2026-11-12: a Claude launch with the hook settings, 0.2 s after the
// session was made) used to sit on the screen and never run: the terminal,
// still in canonical mode, keeps about 1 KB of a line and drops the rest,
// Enter included. On a real tmux with a shell that takes a second to start.

const SOCKET = `hestia-launch-line-test-${process.pid}`;
const tmux = (...args: string[]) => execFileSync('tmux', ['-L', SOCKET, ...args], { encoding: 'utf8' });
const dirs: string[] = [];

afterEach(() => {
  endTmuxServer(SOCKET);
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe('sendCommandLine on a shell still starting', () => {
  it('runs a line longer than the terminal keeps before the shell reads it', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'hestia-launch-line-'));
    dirs.push(dir);
    const out = path.join(dir, 'ran');
    useSessionSockets(async () => SOCKET);
    // A shell that is busy for a second before its line editor reads anything.
    tmux('new-session', '-d', '-s', 'p', '-x', '140', '-y', '40', 'sleep 1; exec bash --norc --noprofile -i');
    const long = 'x'.repeat(2500);
    await sendCommandLine('p', ['sh', '-c', `printf %s "$1" > ${out}`, 'sh', long]);
    // Until the shell has run it (it starts a second late).
    await vi.waitFor(() => expect(readFileSync(out, 'utf8')).toBe(long), { timeout: 5_000, interval: 100 });
  });
});

describe('sttyReadsKeys', () => {
  it('reads canonical mode from stty -a on macOS and Linux', () => {
    expect(sttyReadsKeys('lflags: -icanon -isig -iexten -echo')).toBe(true);
    expect(sttyReadsKeys('lflags: icanon isig iexten echo echoe')).toBe(false);
    expect(sttyReadsKeys('isig -icanon iexten -echo echoe;')).toBe(true);
    expect(sttyReadsKeys('')).toBeNull();
  });
});
