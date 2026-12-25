import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const execFileMock = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, execFile: execFileMock };
});

import { SESSION_PREFIX, TMUX_SOCKET } from '../src/config.js';
import { capturePane } from '../src/multiplexer/tmux/capture.js';
import { sendKey } from '../src/multiplexer/tmux/input.js';
import { getPaneLiveness } from '../src/multiplexer/tmux/liveness.js';
import { getPaneId, getPaneSize } from '../src/multiplexer/tmux/panes.js';
import { __resetForTests, useSessionSockets } from '../src/multiplexer/tmux/run.js';
import { listManagedSessionNames } from '../src/multiplexer/tmux/sessions.js';
import { createLinuxPlatform, useHostPlatform } from '../src/host-platform/index.js';
import { withPassSnapshot } from '../src/host-load/pass-snapshot.js';
import { listPanesOutput } from './support/fake-tmux.js';

// 測試：每一輪輪詢與終端機畫面開幾個 tmux（Q-T1063）
// How many tmux processes one poll round, and one beat of the terminal
// views, start: with 11 sessions the dev backend started 550–660 processes
// a minute (2026-12-10), tmux the most of them. A fake tmux server answers
// from its sessions' screens; each test counts what was run.

type FakePane = { screen: string; activity: number; cursorY: number; history: number; cols: number; rows: number };

const NOW = Date.parse('2026-12-10T03:00:00Z');
const sec = (ms: number) => Math.floor(ms / 1000);
const names = Array.from({ length: 11 }, (_, index) => `${SESSION_PREFIX}00000000-0000-4000-8000-${String(index).padStart(12, '0')}`);
let panes: Map<string, FakePane>;
let ran: string[];

function serve(): void {
  execFileMock.mockImplementation((...call: unknown[]) => {
    const callback = call.at(-1) as (error: Error | null, stdout?: string, stderr?: string) => void;
    const argv = call[1] as string[];
    const server = argv[0] === '-L' ? argv[1]! : 'default';
    const args = argv[0] === '-L' ? argv.slice(2) : argv;
    ran.push(`${server} ${args[0]}`);
    const target = args[args.indexOf('-t') + 1] ?? '';
    const pane = panes.get(target);
    let stdout = '';
    if (server === 'default') stdout = '';
    else if (args[0] === 'list-panes') {
      stdout = listPanesOutput(args, [...panes].map(([name, each], index) => ({
        session: name, command: 'claude', pid: 1000 + index, tty: `/dev/ttys${index}`, id: `%${index}`,
        activity: each.activity, cols: each.cols, rows: each.rows, history: each.history, cursorY: each.cursorY,
      })));
    } else if (args[0] === 'capture-pane') stdout = pane ? pane.screen : '';
    else if (args[0] === 'display-message') stdout = pane ? `${pane.cols}x${pane.rows} 0\n` : '';
    callback(null, stdout, '');
  });
}

/** What one poll round asks of each session's pane (polling/index.ts): is the session there, is its CLI alive, its pane, its screen. */
async function pollRound(): Promise<void> {
  await withPassSnapshot(async () => {
    await listManagedSessionNames(new Set(names));
    for (const name of names) {
      await getPaneLiveness(name, { commands: ['claude'], wrappers: [] });
      await getPaneId(name);
      await capturePane(name);
    }
  });
}

/** One beat of a terminal view of each of `watched` (streams/pane-stream.ts): its screen with attributes and history, and its size. */
async function viewBeat(watched: readonly string[]): Promise<string[]> {
  return Promise.all(watched.map(async (name) => {
    const [screen] = await Promise.all([capturePane(name, { ansi: true, history: 300, polled: true }), getPaneSize(name)]);
    return screen;
  }));
}

function count(prefix: string): number {
  return ran.filter((one) => one.startsWith(prefix)).length;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'performance'] });
  vi.setSystemTime(NOW);
  execFileMock.mockReset();
  __resetForTests();
  useHostPlatform(createLinuxPlatform());
  useSessionSockets(async () => TMUX_SOCKET);
  panes = new Map(names.map((name, index) => [name, { screen: `screen ${index}\n`, activity: sec(NOW) - 60, cursorY: 5, history: 100, cols: 133, rows: 40 }]));
  ran = [];
  serve();
});

afterEach(() => {
  vi.useRealTimers();
  useHostPlatform(null);
  useSessionSockets(async () => null);
});

describe('one poll round', () => {
  it('lists the panes once, on the one server the sessions are on, however many sessions there are', async () => {
    await pollRound();
    expect(count(`${TMUX_SOCKET} list-panes`)).toBe(1);
    // No session is recorded on the user's default server: it isn't asked.
    expect(count('default ')).toBe(0);
    expect(count(`${TMUX_SOCKET} display-message`)).toBe(0);
  });

  it('captures again only the panes that changed since the last round', async () => {
    await pollRound();
    expect(count(`${TMUX_SOCKET} capture-pane`)).toBe(11);
    ran = [];
    vi.advanceTimersByTime(2_000);
    const changed = panes.get(names[3]!)!;
    changed.screen = 'screen 3, more\n';
    changed.activity = sec(Date.now());
    await pollRound();
    expect(ran).toEqual([`${TMUX_SOCKET} list-panes`, `${TMUX_SOCKET} capture-pane`]);
  });

  it('reads the same screens as capturing every pane would', async () => {
    await pollRound();
    vi.advanceTimersByTime(2_000);
    panes.get(names[0]!)!.screen = 'changed\n';
    panes.get(names[0]!)!.activity = sec(Date.now());
    const seen: string[] = [];
    await withPassSnapshot(async () => {
      for (const name of names) seen.push(await capturePane(name));
    });
    expect(seen).toEqual(names.map((name) => panes.get(name)!.screen));
  });

  it('captures again a pane with output in the second of its last capture, resized, or after a key was sent', async () => {
    await pollRound();
    ran = [];
    // Output later in the same second as the capture: the stamp can't tell, so it is captured again.
    panes.get(names[0]!)!.activity = sec(Date.now());
    vi.advanceTimersByTime(1_100);
    await pollRound();
    expect(count(`${TMUX_SOCKET} capture-pane`)).toBe(1);
    ran = [];
    vi.advanceTimersByTime(2_000);
    panes.get(names[1]!)!.cols = 80;
    await pollRound();
    expect(count(`${TMUX_SOCKET} capture-pane`)).toBe(1);
    ran = [];
    vi.advanceTimersByTime(2_000);
    await sendKey(names[2]!, 'Enter');
    await pollRound();
    expect(count(`${TMUX_SOCKET} capture-pane`)).toBe(11);
  });

  it('still lists the default server while a recorded session is on it', async () => {
    useSessionSockets(async (name) => (name === names[0] ? null : TMUX_SOCKET));
    await pollRound();
    expect(count('default list-panes')).toBe(1);
  });
});

describe('the terminal views\' beat', () => {
  it('reads every watched pane from one list-panes and captures none that did not change', async () => {
    const watched = names.slice(0, 3);
    expect(await viewBeat(watched)).toEqual(watched.map((name) => panes.get(name)!.screen));
    expect(count(`${TMUX_SOCKET} list-panes`)).toBe(1);
    expect(count(`${TMUX_SOCKET} capture-pane`)).toBe(3);
    ran = [];
    vi.advanceTimersByTime(2_000);
    expect(await viewBeat(watched)).toEqual(watched.map((name) => panes.get(name)!.screen));
    expect(ran).toEqual([`${TMUX_SOCKET} list-panes`]);
    ran = [];
    vi.advanceTimersByTime(700);
    panes.get(watched[1]!)!.screen = 'typed\n';
    panes.get(watched[1]!)!.activity = sec(Date.now());
    expect(await viewBeat(watched)).toEqual(watched.map((name) => panes.get(name)!.screen));
    expect(ran).toEqual([`${TMUX_SOCKET} list-panes`, `${TMUX_SOCKET} capture-pane`]);
  });

  it('gives the pane\'s size from the same list', async () => {
    expect(await getPaneSize(names[0]!)).toEqual({ cols: 133, rows: 40, alternate: false });
    expect(ran).toEqual([`${TMUX_SOCKET} list-panes`]);
  });

  it('captures an unchanged screen again once a while has passed', async () => {
    await viewBeat([names[0]!]);
    ran = [];
    vi.advanceTimersByTime(60_000);
    await viewBeat([names[0]!]);
    expect(count(`${TMUX_SOCKET} capture-pane`)).toBe(1);
  });
});

// The poller's idle backoff (host-load/poll-cadence.ts, Q-T1063): input into
// any session ends it at once; reading the panes doesn't.
describe('the poller\'s idle backoff', () => {
  it('ends when anything is typed into a session, not when panes are only read', async () => {
    const cadence = await import('../src/host-load/poll-cadence.js');
    const { POLL_IDLE_MAX_MS, POLL_INTERVAL_MS } = await import('../src/config.js');
    try {
      for (let pass = 0; pass < 12; pass += 1) cadence.notePass(true);
      expect(cadence.idleDelayMs()).toBe(POLL_IDLE_MAX_MS);
      await pollRound();
      await viewBeat([names[0]!]);
      expect(cadence.idleDelayMs()).toBe(POLL_IDLE_MAX_MS);
      await sendKey(names[2]!, 'Enter');
      expect(cadence.idleDelayMs()).toBe(POLL_INTERVAL_MS);
    } finally {
      cadence.__resetPollCadenceForTests();
    }
  });
});
