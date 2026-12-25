import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// 測試：終端機畫面改由 tmux 的控制模式通知（ADR 0111）。假的 tmux：
// execFile 是一次一個的 tmux 程序（list-panes、capture-pane…），spawn 是
// 長駐的控制用戶端（從 stdin 收指令、從 stdout 回 %begin/%end 與通知）。
// 每個測試數開了幾個程序、送了哪些指令。

const execFileMock = vi.hoisted(() => vi.fn());
const spawnMock = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, execFile: execFileMock, spawn: spawnMock };
});

import { PANE_CAPTURE_TIMEOUT_MS, PANE_CONTROL_LINGER_MS, SESSION_PREFIX, TMUX_SOCKET } from '../src/config.js';
import {
  __resetControlForTests, __setControlForTests, commandLine, ControlClosed, readScreen, screenSize, versionSupportsControl, watchScreen,
} from '../src/multiplexer/tmux/control.js';
import { __resetForTests as resetRun, useSessionSockets } from '../src/multiplexer/tmux/run.js';
import { createTmuxMultiplexer } from '../src/multiplexer/tmux/index.js';
import { useMultiplexer, type ScreenEvent } from '../src/multiplexer/index.js';
import { createLinuxPlatform, useHostPlatform } from '../src/host-platform/index.js';
import { listPanesOutput } from './support/fake-tmux.js';

const NAME = `${SESSION_PREFIX}00000000-0000-4000-8000-000000000001`;

/** A control client as tmux runs one: answers every command line in order, tells of output when asked to. */
class FakeClient extends EventEmitter {
  exitCode: number | null = null;
  readonly written: string[] = [];
  readonly stdout = new EventEmitter();
  /** Leave commands unanswered (a client stuck after the host slept). */
  stuck = false;
  private number = 100;
  readonly stdin = {
    on: () => undefined,
    write: (line: string) => {
      for (const one of line.split('\n').filter(Boolean)) {
        this.written.push(one);
        if (!this.stuck) this.answer(one);
      }
      return true;
    },
    end: () => queueMicrotask(() => this.exit(0)),
  };

  constructor(readonly argv: string[], private readonly screen: () => string[]) {
    super();
    queueMicrotask(() => this.block([], true, 0));
  }

  print(text: string): void {
    queueMicrotask(() => this.stdout.emit('data', Buffer.from(text)));
  }

  private block(lines: string[], ok: boolean, flags = 1): void {
    const stamp = `1797208491 ${this.number++} ${flags}`;
    this.print(`%begin ${stamp}\n${lines.map((line) => `${line}\n`).join('')}%${ok ? 'end' : 'error'} ${stamp}\n`);
  }

  private answer(line: string): void {
    if (line.startsWith('capture-pane')) this.block(this.screen(), true);
    else if (line.startsWith('display-message')) this.block(['133x40 0'], true);
    else if (line.startsWith('refresh-client')) this.block([], true);
    else this.block([`unknown command: ${line}`], false);
  }

  output(pane = '%0'): void {
    this.print(`%output ${pane} \\033[31mx\\033[0m\\015\\012\n`);
  }

  exit(code: number | null): void {
    if (this.exitCode !== null) return;
    this.exitCode = code ?? 1;
    this.emit('exit', code);
  }

  kill(): boolean {
    queueMicrotask(() => this.exit(null));
    return true;
  }
}

let clients: FakeClient[];
let ran: string[];
let screen: string[];
let sessionThere: boolean;

function serve(): void {
  execFileMock.mockImplementation((...call: unknown[]) => {
    const callback = call.at(-1) as (error: (Error & { stderr?: string }) | null, stdout?: string, stderr?: string) => void;
    const argv = call[1] as string[];
    const args = argv[0] === '-L' ? argv.slice(2) : argv;
    ran.push(args[0]!);
    if (args[0] === '-V') return callback(null, 'tmux 3.8\n', '');
    if (args[0] === 'has-session') {
      if (sessionThere) return callback(null, '', '');
      const error = Object.assign(new Error('exit 1'), { stderr: `can't find session: ${NAME}\n` });
      return callback(error, '', error.stderr);
    }
    if (args[0] === 'list-panes') {
      const pane = { session: NAME, command: 'claude', pid: 1000, tty: '/dev/ttys001', id: '%0', activity: Math.floor(Date.now() / 1000), cols: 133, rows: 40, history: 100, cursorY: Date.now() % 40 };
      return callback(null, listPanesOutput(args, [pane]), '');
    }
    if (args[0] === 'capture-pane') return callback(null, screen.map((line) => `${line}\n`).join(''), '');
    return callback(null, '', '');
  });
  spawnMock.mockImplementation((_file: string, argv: string[]) => {
    const client = new FakeClient(argv, () => screen);
    clients.push(client);
    return client;
  });
}

function heard(): { events: ScreenEvent[]; listener: (event: ScreenEvent) => void } {
  const events: ScreenEvent[] = [];
  return { events, listener: (event) => events.push(event) };
}

const flush = () => vi.advanceTimersByTimeAsync(0);
const last = () => clients.at(-1)!;

beforeEach(() => {
  vi.useFakeTimers();
  execFileMock.mockReset();
  spawnMock.mockReset();
  clients = [];
  ran = [];
  screen = ['$ claude', 'working…'];
  sessionThere = true;
  serve();
  resetRun();
  useHostPlatform(createLinuxPlatform());
  useSessionSockets(async () => TMUX_SOCKET);
  __setControlForTests({ enabled: true, version: 'tmux 3.8' });
});

afterEach(() => {
  __resetControlForTests();
  __setControlForTests();
  useSessionSockets(async () => null);
  useHostPlatform(null);
  vi.useRealTimers();
});

describe('which sessions get a control client (controlFor)', () => {
  it('none while the switch is off: watchScreen says it can\'t', async () => {
    __setControlForTests({ enabled: false, version: 'tmux 3.8' });
    expect(watchScreen(NAME, () => {})).toBeNull();
    await flush();
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it('none on a tmux older than 3.2, nor on a server not its own: the view keeps polling', async () => {
    __setControlForTests({ enabled: true, version: 'tmux 3.1c' });
    const old = heard();
    expect(watchScreen(NAME, old.listener)).not.toBeNull();
    await flush();
    __resetControlForTests();
    __setControlForTests({ enabled: true, version: 'tmux 3.8' });
    useSessionSockets(async () => null);
    const elsewhere = heard();
    watchScreen(NAME, elsewhere.listener);
    await flush();
    expect(spawnMock).not.toHaveBeenCalled();
    expect([...old.events, ...elsewhere.events]).toEqual([]);
  });

  it.each([
    ['tmux 3.8', true], ['tmux 3.4', true], ['tmux 3.2', true], ['tmux 3.2a', true], ['tmux next-3.9', true], ['tmux master', true],
    ['tmux 3.1c', false], ['tmux 3.0a', false], ['tmux 2.9', false], ['', false], [null, false],
  ])('tmux -V %j: control mode %s', (version, supported) => {
    expect(versionSupportsControl(version)).toBe(supported);
  });
});

describe('a control client\'s life', () => {
  it('starts on the first watcher, attached with ignore-size and pause-after, never read-only', async () => {
    const one = heard();
    watchScreen(NAME, one.listener);
    await flush();
    expect(spawnMock).toHaveBeenCalledTimes(1);
    expect(last().argv).toEqual(['-L', TMUX_SOCKET, '-C', 'attach', '-t', NAME, '-f', 'ignore-size,pause-after=2']);
    expect(one.events).toEqual(['watching']);
    // A second watcher shares it and hears at once that it is followed.
    const two = heard();
    watchScreen(NAME, two.listener);
    expect(two.events).toEqual(['watching']);
    expect(spawnMock).toHaveBeenCalledTimes(1);
  });

  it('stays PANE_CONTROL_LINGER_MS after the last watcher left, then ends by closing its stdin', async () => {
    const stops = [watchScreen(NAME, () => {})!, watchScreen(NAME, () => {})!];
    await flush();
    stops[0]!();
    stops[1]!();
    stops[1]!(); // a second call does nothing
    await vi.advanceTimersByTimeAsync(PANE_CONTROL_LINGER_MS - 100);
    expect(last().exitCode).toBeNull();
    // Opened again meanwhile: the same client.
    const again = heard();
    const stop = watchScreen(NAME, again.listener)!;
    expect(again.events).toEqual(['watching']);
    stop();
    await vi.advanceTimersByTimeAsync(PANE_CONTROL_LINGER_MS);
    expect(spawnMock).toHaveBeenCalledTimes(1);
    expect(last().exitCode).toBe(0);
    expect(readScreen(NAME)).toBeNull();
  });

  it('reads the screen and its size through the client, starting no tmux process', async () => {
    watchScreen(NAME, () => {});
    await flush();
    ran = [];
    const [text, size] = await Promise.all([readScreen(NAME, { ansi: true, history: 300 }), screenSize(NAME)]);
    expect(text).toBe('$ claude\nworking…\n');
    expect(size).toEqual({ cols: 133, rows: 40, alternate: false });
    expect(last().written).toEqual([`capture-pane -p -t ${NAME} -e -S -300`, `display-message -p -t ${NAME} '#{pane_width}x#{pane_height} #{alternate_on}'`]);
    expect(ran).toEqual([]);
  });
});

describe('a pane that floods', () => {
  it('is paused at its first output and continued just before the next capture; never turned off', async () => {
    const one = heard();
    watchScreen(NAME, one.listener);
    await flush();
    for (let line = 0; line < 500; line += 1) last().output();
    await flush();
    expect(last().written).toEqual(["refresh-client -A '%0:pause'"]);
    expect(one.events.filter((event) => event === 'changed').length).toBeGreaterThan(0);
    await readScreen(NAME);
    last().output();
    await flush();
    expect(last().written).toEqual(["refresh-client -A '%0:pause'", "refresh-client -A '%0:continue'", `capture-pane -p -t ${NAME}`, "refresh-client -A '%0:pause'"]);
    expect(last().written.some((line) => line.includes(':off'))).toBe(false);
  });

  it('a pane tmux paused itself (pause-after) is continued before the next capture too', async () => {
    watchScreen(NAME, () => {});
    await flush();
    last().print('%pause %0\n');
    await flush();
    await readScreen(NAME);
    expect(last().written).toEqual(["refresh-client -A '%0:continue'", `capture-pane -p -t ${NAME}`]);
  });
});

describe('a client that ends while watched', () => {
  it('is attached again after 1, then 2 s, the view polling meanwhile', async () => {
    const one = heard();
    watchScreen(NAME, one.listener);
    await flush();
    last().exit(1); // tmux killed, or the host slept
    await flush();
    expect(one.events).toEqual(['watching', 'polling']);
    expect(ran).toContain('has-session');
    await vi.advanceTimersByTimeAsync(900);
    expect(spawnMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(100);
    expect(spawnMock).toHaveBeenCalledTimes(2);
    expect(one.events).toEqual(['watching', 'polling', 'watching']);
    // Attached again, the wait starts over at 1 s.
    last().exit(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(spawnMock).toHaveBeenCalledTimes(3);
  });

  it('waits 1, 2, 4 s while it can\'t attach', async () => {
    watchScreen(NAME, () => {});
    await flush();
    spawnMock.mockImplementation((_file: string, argv: string[]) => {
      const client = new FakeClient(argv, () => screen);
      clients.push(client);
      queueMicrotask(() => client.exit(1)); // before its attach reply
      return client;
    });
    last().exit(1);
    const spawnedAt: number[] = [];
    for (let ms = 0; ms < 10_000; ms += 100) {
      const before = spawnMock.mock.calls.length;
      await vi.advanceTimersByTimeAsync(100);
      if (spawnMock.mock.calls.length > before) spawnedAt.push(ms + 100);
    }
    // The third end within 5 minutes: no more.
    expect(spawnedAt).toEqual([1_000, 3_000]);
  });

  it('ends for good when tmux says the session is gone', async () => {
    const one = heard();
    watchScreen(NAME, one.listener);
    await flush();
    sessionThere = false;
    last().print('%exit\n');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(spawnMock).toHaveBeenCalledTimes(1);
    expect(one.events).toEqual(['watching', 'polling']);
  });

  it('after 3 ends within 5 minutes, polls until nobody watches it (tmux_control_unavailable), and tries again for the next watcher', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const stop = watchScreen(NAME, () => {})!;
    for (let end = 0; end < 3; end += 1) {
      await vi.advanceTimersByTimeAsync(2_000);
      last().exit(1);
    }
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(spawnMock).toHaveBeenCalledTimes(3);
    expect(warn.mock.calls.some((call) => String(call[0]).includes('tmux_control_unavailable'))).toBe(true);
    expect(readScreen(NAME)).toBeNull();
    stop();
    await vi.advanceTimersByTimeAsync(PANE_CONTROL_LINGER_MS);
    watchScreen(NAME, () => {});
    await flush();
    expect(spawnMock).toHaveBeenCalledTimes(4);
    warn.mockRestore();
  });

  it('a line it can\'t read: dropped at once and polled while watched (tmux_control_desync)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const one = heard();
    watchScreen(NAME, one.listener);
    await flush();
    last().print('%end 1 2 1\n');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(one.events).toEqual(['watching', 'polling']);
    expect(last().exitCode).not.toBeNull();
    expect(spawnMock).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls.some((call) => String(call[0]).includes('tmux_control_desync'))).toBe(true);
    warn.mockRestore();
  });

  it('a capture not answered in PANE_CAPTURE_TIMEOUT_MS: the client is killed, the read handed back, and it is attached again', async () => {
    watchScreen(NAME, () => {});
    await flush();
    last().stuck = true;
    const read = readScreen(NAME)!;
    const failed = expect(read).rejects.toBeInstanceOf(ControlClosed);
    await vi.advanceTimersByTimeAsync(PANE_CAPTURE_TIMEOUT_MS);
    await failed;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(spawnMock).toHaveBeenCalledTimes(2);
  });
});

describe('the commands it writes', () => {
  it('quotes what tmux would read otherwise, and refuses what it can\'t quote', () => {
    expect(commandLine(['refresh-client', '-A', '%3:pause'])).toBe("refresh-client -A '%3:pause'");
    expect(commandLine(['capture-pane', '-p', '-t', NAME, '-S', '-300'])).toBe(`capture-pane -p -t ${NAME} -S -300`);
    expect(() => commandLine(['display-message', "it's"])).toThrow(/tmux_control_argument/);
    expect(() => commandLine(['x', 'a\nkill-server'])).toThrow(/tmux_control_argument/);
  });

  it('never attaches to a session whose name is not of its own shape', async () => {
    watchScreen("bad'name", () => {});
    await flush();
    expect(spawnMock).not.toHaveBeenCalled();
  });
});

// Q-T1270: how many processes one open terminal view starts in a minute
// while Claude replies (its spinner prints every 100 ms), the beat (off)
// against control mode (on). The view is streams/pane-stream.ts on the tmux
// multiplexer; a process is an execFile (one tmux command) or a spawn (the
// control client).
describe('processes a minute with one terminal view open while the CLI replies', () => {
  async function minute(on: boolean): Promise<{ processes: number; captures: number; frames: number }> {
    __setControlForTests({ enabled: on });
    useMultiplexer(createTmuxMultiplexer());
    const paneStream = await import('../src/streams/pane-stream.js');
    paneStream.__resetForTests();
    let frames = 0;
    let tick = 0;
    const spinner = setInterval(() => {
      tick += 1;
      screen = ['$ claude', `working${'.'.repeat(tick % 4)} ${tick}`];
      clients.at(-1)?.output();
    }, 100);
    try {
      const stop = paneStream.subscribe(NAME, { ansi: true, history: 300 }, (update) => { if ('content' in update) frames += 1; });
      await vi.advanceTimersByTimeAsync(60_000);
      stop();
      const captures = ran.filter((one) => one === 'capture-pane').length + clients.reduce((sum, client) => sum + client.written.filter((line) => line.startsWith('capture-pane')).length, 0);
      return { processes: execFileMock.mock.calls.length + spawnMock.mock.calls.length, captures, frames };
    } finally {
      clearInterval(spinner);
      paneStream.__resetForTests();
      useMultiplexer(null);
    }
  }

  // Each a capture a beat (0.7 s) and a new screen each time.
  it('off: every beat lists the panes and captures: 172 processes', async () => {
    expect(await minute(false)).toEqual({ processes: 172, captures: 86, frames: 86 });
  });

  it('on: tmux -V once, the first screen (list-panes, capture-pane) and the control client: 4, the screen as current', async () => {
    expect(await minute(true)).toEqual({ processes: 4, captures: 86, frames: 86 });
  });
});
