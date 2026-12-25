// Starting a command line in a session's pane (a CLI's launch) for the
// tmux multiplexer (ADR 0079): typed the literal way with a mark after it
// that says when it has run and returned, a long line only once the pane's
// shell reads its line editor. Run through run.ts.
import { spawn } from 'node:child_process';
import { closeSync, constants as fsConstants, openSync } from 'node:fs';
import { childEnv } from '../../programs/child-env.js';
import { sendText, sleep } from './input.js';
import { tmuxFor } from './run.js';

// Sends a command line (e.g. launching a provider CLI) the same literal way,
// with a mark after it: once the command has run and returned, the pane's
// own shell sets LAUNCH_ENDED_OPTION on the pane (tmux run inside a pane
// targets that pane and its server through $TMUX and $TMUX_PANE). That
// tells "ran and quit" apart from "not started yet": on a busy host the
// shell can take a long while to get to the line, and either way the pane
// shows the shell (sync/startup.ts judgeStartup). `;` and `tmux set-option`
// read the same in bash, zsh, sh, dash and fish. The mark is cleared first,
// so an earlier launch's never counts; without tmux on the shell's PATH the
// mark never comes, and the launch is judged by time alone.
export const LAUNCH_ENDED_OPTION = '@hestia-launch-ended';

export function launchCommandLine(argv: readonly string[]): string {
  return `${argv.map(shellQuoteForDisplay).join(' ')}; tmux set-option -p ${LAUNCH_ENDED_OPTION} 1`;
}

export async function sendCommandLine(target: string, argv: string[]): Promise<void> {
  await tmuxFor(target, ['set-option', '-p', '-u', '-t', target, LAUNCH_ENDED_OPTION]).catch(() => undefined);
  const line = launchCommandLine(argv);
  if (Buffer.byteLength(line) >= CANONICAL_LINE_BYTES) await waitForLineEditor(target);
  await sendText(target, line);
}

// A terminal still in canonical mode — the pane's shell not reading its
// line editor yet, e.g. zsh loading .zshrc right after the pane opened —
// keeps at most MAX_CANON bytes of a typed line (1024 on macOS; Linux
// 4096) and drops the rest, Enter included: the launch line sits on the
// screen and never runs (2026-11-12, a Claude launch carrying the hook
// settings typed 0.2 s after the session was made, zsh ready after 1.3 s;
// reproduced in an isolated tmux: 900 bytes ran, 1500 did not). zsh, bash
// and fish turn canonical mode off while they read a line, so a long line
// waits for that, up to SHELL_READY_TIMEOUT_MS; when the terminal can't be
// read it goes at once, as before.
export const CANONICAL_LINE_BYTES = 1000;
const SHELL_READY_TIMEOUT_MS = 5_000;
const SHELL_READY_POLL_MS = 100;

/** `stty -a` output says the terminal hands keys over one by one (a line editor is reading): true; canonical: false; unreadable: null. */
export function sttyReadsKeys(sttyOutput: string): boolean | null {
  const flags = sttyOutput.split(/[\s;]+/);
  if (flags.includes('-icanon')) return true;
  if (flags.includes('icanon')) return false;
  return null;
}

async function waitForLineEditor(target: string): Promise<void> {
  const tty = (await tmuxFor(target, ['display-message', '-p', '-t', target, '#{pane_tty}']).catch(() => '')).trim();
  if (!tty.startsWith('/dev/')) return;
  const deadline = Date.now() + SHELL_READY_TIMEOUT_MS;
  for (;;) {
    const reads = sttyReadsKeys(await sttyOf(tty));
    if (reads !== false || Date.now() >= deadline) return;
    await sleep(SHELL_READY_POLL_MS);
  }
}

// stty reads the terminal it is given as stdin (`stty -a < tty`, the same on
// macOS and Linux); opened without becoming the backend's controlling terminal.
async function sttyOf(tty: string): Promise<string> {
  let fd: number;
  try {
    fd = openSync(tty, fsConstants.O_RDONLY | fsConstants.O_NOCTTY | fsConstants.O_NONBLOCK);
  } catch {
    return '';
  }
  try {
    return await new Promise<string>((resolve) => {
      const child = spawn('stty', ['-a'], { stdio: [fd, 'pipe', 'ignore'], env: childEnv() });
      let out = '';
      child.stdout?.on('data', (chunk: Buffer) => { out += chunk.toString(); });
      child.on('error', () => resolve(''));
      child.on('close', (code) => resolve(code === 0 ? out : ''));
    });
  } finally {
    closeSync(fd);
  }
}

/** Whether the last command line sendCommandLine typed has run and returned; null when the pane can't be read. */
export async function launchLineEnded(target: string): Promise<boolean | null> {
  try {
    return (await tmuxFor(target, ['display-message', '-p', '-t', target, `#{${LAUNCH_ENDED_OPTION}}`])).trim() === '1';
  } catch {
    return null;
  }
}

// tmux send-keys -l takes the exact bytes we give it — the pane's own shell
// is what interprets them, so this only needs to be safe enough for a
// human-readable command line typed into an interactive shell, not a shell
// script. Single-quote each argv element and escape embedded single quotes.
export function shellQuoteForDisplay(arg: string): string {
  if (/^[A-Za-z0-9_\-./=]+$/.test(arg)) return arg;
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}
