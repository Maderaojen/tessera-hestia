// Terminal views on tmux's control mode (ADR 0111): while someone watches a
// session's screen, one long-lived control client (`tmux -C attach`) is
// attached to it; tmux tells it when the pane prints, and the screen is
// read through it (capture-pane on its stdin), so watching starts no tmux
// process a beat. streams/pane-stream.ts asks only `watchScreen` (the multiplexer's
// interface); the screen reads (readScreen, screenSize) take the client
// when one is attached (index.ts), and today's capture otherwise.
//
// - Whether a session gets one is decided in one place, controlFor: the
//   switch (HESTIA_TMUX_CONTROL), tmux 3.2 or later, the session on this
//   install's own server, and the session not found unfit since it was
//   first watched. Otherwise the view polls as before.
// - The client lives from the first watcher until PANE_CONTROL_LINGER_MS
//   after the last; closing its stdin ends it (and so does the backend
//   exiting). It never starts a server (`attach` only).
// - It sends only the fixed read commands below, built from templates with
//   the session's name and pane ids checked first; nothing typed or shown
//   goes in. Not `read-only`: on tmux 3.8 that refuses the send-keys of
//   every other client of the session (input.ts).
// - A pane that printed is paused for this client at once (`refresh-client
//   -A '%N:pause'`; never `off`, which stops tmux reading the pane) and
//   continued just before the next capture, so a flood costs one
//   notification a capture. pause-after=2 lets tmux pause it too when the
//   backend falls behind.
// - A client that ends while watched: the session gone ends nothing more
//   (the view finds it gone); otherwise it is attached again after 1, 2,
//   4… 30 s, the view polling meanwhile. 3 ends within 5 minutes, or
//   anything it can't read (control-parse.ts), and the session polls until
//   nobody watches it.
// Removing it: this file, control-parse.ts, watchScreen and screenEvents
// (ADR 0111 「退回與移除」).
import { spawn, type ChildProcess } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { childEnv } from '../../programs/child-env.js';
import { PANE_CAPTURE_TIMEOUT_MS, PANE_CONTROL_LINGER_MS, TMUX_CONTROL, TMUX_SOCKET } from '../../config.js';
import { commandPath } from '../../programs/command-path.js';
import { runProgram } from '../../programs/run-program.js';
import type { ScreenEvent, ScreenReadOptions, ScreenSize } from '../types.js';
import { buildCapturePaneArgs } from './capture.js';
import { ControlParser, type ControlEvent } from './control-parse.js';
import { serverOf } from './run.js';
import { sessionPresence } from './sessions.js';

/** Waits before attaching again after the client ended (the last repeats). */
export const CONTROL_RETRY_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000] as const;
/** Ends within this window… */
export const CONTROL_FAILURE_WINDOW_MS = 5 * 60_000;
/** …this many times: the session polls until nobody watches it. */
export const CONTROL_FAILURES_MAX = 3;
// How far behind tmux lets this client fall before pausing a pane itself (seconds).
const PAUSE_AFTER_S = 2;
// The first version with `attach -f` and pause-after.
const MINIMUM = [3, 2] as const;

const SESSION_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const PANE_ID = /^%\d+$/;
const BARE = /^[A-Za-z0-9._/=,-]+$/;

/** A closed client's answer to what was asked of it: read the screen the usual way instead. */
export class ControlClosed extends Error {}
/** tmux refused a command (`%error`), its message. */
export class ControlRefused extends Error {}

type Listener = (event: ScreenEvent) => void;

// ---- the switch and the version: what controlFor decides on ----

let enabled = TMUX_CONTROL;
let versionText: Promise<string | null> | null = null;

/** Whether `tmux -V`'s answer is 3.2 or later (a build of the next one, `next-3.6` or `master`, is). */
export function versionSupportsControl(text: string | null): boolean {
  if (!text) return false;
  const match = /(\d+)\.(\d+)/.exec(text);
  if (!match) return /\bmaster\b/.test(text);
  const [major, minor] = [Number(match[1]), Number(match[2])];
  return major > MINIMUM[0] || (major === MINIMUM[0] && minor >= MINIMUM[1]);
}

function tmuxVersion(): Promise<string | null> {
  versionText ??= runProgram('tmux', ['-V'], { timeoutMs: PANE_CAPTURE_TIMEOUT_MS }).then(({ stdout }) => stdout.trim(), () => null);
  return versionText;
}

/**
 * Whether the session's screen is watched through a control client (ADR
 * 0111 decision 8): the switch is on, tmux is 3.2 or later, the session is
 * on this install's own server under a name of its own shape, and it was
 * not found unfit while watched. False: the view polls.
 */
export async function controlFor(name: string): Promise<boolean> {
  if (!enabled || !SESSION_NAME.test(name)) return false;
  if (watches.get(name)?.unfit) return false;
  if ((await serverOf(name)) !== TMUX_SOCKET) return false;
  return versionSupportsControl(await tmuxVersion());
}

// ---- the commands it sends ----

/** One command line for the client's stdin: every argument bare, or in single quotes when it can be; anything else is refused. */
export function commandLine(args: readonly string[]): string {
  return args.map((arg) => {
    if (BARE.test(arg) && !arg.startsWith('#')) return arg;
    if (!/['\n\r\\]/.test(arg)) return `'${arg}'`;
    throw new Error(`tmux_control_argument: ${JSON.stringify(arg.slice(0, 40))}`);
  }).join(' ');
}

function needName(name: string): string {
  if (!SESSION_NAME.test(name)) throw new Error('tmux_control_argument: session name');
  return name;
}

function needPane(pane: string): string {
  if (!PANE_ID.test(pane)) throw new Error('tmux_control_argument: pane id');
  return pane;
}

export const commands = {
  capture: (name: string, options: ScreenReadOptions = {}) => buildCapturePaneArgs(needName(name), { ansi: options.ansi, history: options.history }),
  size: (name: string) => ['display-message', '-p', '-t', needName(name), '#{pane_width}x#{pane_height} #{alternate_on}'],
  pause: (pane: string) => ['refresh-client', '-A', `${needPane(pane)}:pause`],
  resume: (pane: string) => ['refresh-client', '-A', `${needPane(pane)}:continue`],
};

// ---- one client ----

type Pending = { read: boolean; resolve: (lines: string[]) => void; reject: (error: Error) => void; timer: NodeJS.Timeout | undefined };
type EndReason = 'exit' | 'desync' | 'timeout' | 'failed';
type ClientEvents = { attached: () => void; changed: () => void; ended: (reason: EndReason, detail: string) => void };

class ControlClient {
  attached = false;
  private ended = false;
  private readonly parser = new ControlParser();
  private readonly decoder = new StringDecoder('utf8');
  // What tmux answers, in the order asked: tmux runs a client's commands in order, one reply each. The first is the attach's own.
  private readonly pending: Pending[] = [];
  private readonly paused = new Set<string>();
  private readonly child: ChildProcess;

  constructor(readonly name: string, socket: string, private readonly on: ClientEvents) {
    const env = childEnv();
    this.child = spawn(commandPath('tmux', env.PATH), ['-L', socket, '-C', 'attach', '-t', needName(name), '-f', `ignore-size,pause-after=${PAUSE_AFTER_S}`], {
      env, stdio: ['pipe', 'pipe', 'ignore'],
    });
    this.pending.push(this.waiter(false, () => {
      this.attached = true;
      this.on.attached();
    }, (error) => this.end('failed', error.message)));
    this.child.stdin?.on('error', () => undefined);
    this.child.stdout?.on('data', (chunk: Buffer) => this.read(this.decoder.write(chunk)));
    this.child.on('error', (error) => this.end('failed', error.message));
    this.child.on('exit', (code) => this.end('exit', `exited ${code ?? '?'}`));
  }

  private waiter(read: boolean, resolve: (lines: string[]) => void, reject: (error: Error) => void): Pending {
    const pending: Pending = { read, resolve, reject, timer: undefined };
    pending.timer = setTimeout(() => this.end('timeout', 'no answer'), PANE_CAPTURE_TIMEOUT_MS);
    pending.timer.unref?.();
    return pending;
  }

  private read(text: string): void {
    for (const event of this.parser.feed(text)) {
      if (this.ended) return;
      this.handle(event);
    }
  }

  private handle(event: ControlEvent): void {
    switch (event.kind) {
      case 'reply': {
        const pending = this.pending.shift();
        if (!pending) { this.end('desync', 'a reply nobody asked for'); return; }
        clearTimeout(pending.timer);
        // A refresh-client's reply carries only what it caused (tmux 3.4: its %pause or %continue).
        if (!event.ok) pending.reject(new ControlRefused(event.lines.join('\n')));
        else pending.resolve(pending.read ? event.lines : []);
        return;
      }
      case 'output':
        if (!this.paused.has(event.pane)) {
          this.paused.add(event.pane);
          void this.ask(commands.pause(event.pane), false).catch(() => undefined);
        }
        this.on.changed();
        return;
      case 'pause':
        this.paused.add(event.pane);
        this.on.changed();
        return;
      case 'layout':
        this.on.changed();
        return;
      case 'continue':
        return;
      case 'exit':
        this.end('exit', '%exit');
        return;
      case 'desync':
        this.end('desync', event.line);
    }
  }

  private ask(args: string[], read: boolean): Promise<string[]> {
    if (this.ended) return Promise.reject(new ControlClosed('tmux_control_closed'));
    const line = commandLine(args);
    return new Promise((resolve, reject) => {
      this.pending.push(this.waiter(read, resolve, reject));
      this.child.stdin?.write(`${line}\n`);
    });
  }

  /** The screen as capture-pane prints it; every paused pane continued first, so what it prints next is told again. */
  async capture(options: ScreenReadOptions): Promise<string> {
    for (const pane of this.paused) void this.ask(commands.resume(pane), false).catch(() => undefined);
    this.paused.clear();
    const lines = await this.ask(commands.capture(this.name, options), true);
    return lines.map((line) => `${line}\n`).join('');
  }

  async size(): Promise<ScreenSize | null> {
    const lines = await this.ask(commands.size(this.name), true).catch((error: unknown) => {
      if (error instanceof ControlRefused) return null; // the pane is gone
      throw error;
    });
    const match = lines && /^(\d+)x(\d+)(?: ([01]))?/.exec(lines[0] ?? '');
    return match ? { cols: Number(match[1]), rows: Number(match[2]), alternate: match[3] === '1' } : null;
  }

  /** Ended on purpose: its stdin closed (tmux ends it), killed if it stays. */
  close(): void {
    if (this.ended) return;
    this.ended = true;
    this.rejectAll();
    this.child.stdin?.end();
    setTimeout(() => { if (this.child.exitCode === null) this.child.kill(); }, 2_000).unref?.();
  }

  private end(reason: EndReason, detail: string): void {
    if (this.ended) return;
    this.ended = true;
    this.rejectAll();
    this.child.stdin?.end();
    if (this.child.exitCode === null) this.child.kill();
    this.on.ended(reason, detail);
  }

  private rejectAll(): void {
    for (const pending of this.pending.splice(0)) {
      clearTimeout(pending.timer);
      pending.reject(new ControlClosed('tmux_control_closed'));
    }
  }
}

// ---- who watches which session ----

type Watch = {
  name: string;
  listeners: Set<Listener>;
  client: ControlClient | null;
  /** Told 'watching' and not 'polling' since. */
  watching: boolean;
  /** Found unfit while watched: it polls until nobody watches it. */
  unfit: boolean;
  done: boolean;
  ends: number[];
  attempt: number;
  retry: NodeJS.Timeout | undefined;
  linger: NodeJS.Timeout | undefined;
  /** When the pane last printed, as the client was told (ms). */
  outputAt: number | null;
};

const watches = new Map<string, Watch>();

function tell(watch: Watch, event: ScreenEvent): void {
  if (event === 'watching') watch.watching = true;
  if (event === 'polling') {
    if (!watch.watching) return;
    watch.watching = false;
  }
  for (const listener of watch.listeners) listener(event);
}

async function connect(watch: Watch): Promise<void> {
  if (watch.done || watch.client) return;
  if (!(await controlFor(watch.name).catch(() => false)) || watch.done || watch.client) return;
  watch.client = new ControlClient(watch.name, TMUX_SOCKET, {
    attached: () => {
      watch.attempt = 0;
      tell(watch, 'watching');
    },
    changed: () => {
      watch.outputAt = Date.now();
      if (watch.watching) tell(watch, 'changed');
    },
    ended: (reason, detail) => void ended(watch, reason, detail),
  });
}

async function ended(watch: Watch, reason: EndReason, detail: string): Promise<void> {
  watch.client = null;
  if (watch.done) return;
  tell(watch, 'polling');
  if (reason === 'desync') {
    watch.unfit = true;
    console.warn(`[pane] tmux_control_desync ${watch.name}: polling it while watched (${detail})`);
    return;
  }
  const presence = await sessionPresence(watch.name, { fresh: true }).catch(() => 'unknown' as const);
  if (watch.done || presence === 'gone') return;
  const now = Date.now();
  watch.ends = [...watch.ends.filter((at) => now - at < CONTROL_FAILURE_WINDOW_MS), now];
  if (watch.ends.length >= CONTROL_FAILURES_MAX) {
    watch.unfit = true;
    console.warn(`[pane] tmux_control_unavailable ${watch.name}: ended ${watch.ends.length} times in ${CONTROL_FAILURE_WINDOW_MS / 60_000} minutes (${reason}: ${detail}); polling it while watched`);
    return;
  }
  const wait = CONTROL_RETRY_MS[Math.min(watch.attempt, CONTROL_RETRY_MS.length - 1)]!;
  watch.attempt += 1;
  watch.retry = setTimeout(() => {
    watch.retry = undefined;
    void connect(watch);
  }, wait);
  watch.retry.unref?.();
}

function finish(watch: Watch): void {
  watch.done = true;
  clearTimeout(watch.retry);
  clearTimeout(watch.linger);
  watch.client?.close();
  watch.client = null;
  if (watches.get(watch.name) === watch) watches.delete(watch.name);
}

/**
 * Follow the session's screen (the multiplexer's watchScreen): `listener`
 * hears 'watching' once tmux tells of its output, 'changed' when it did,
 * 'polling' when it no longer can. Null when control mode is off; a session
 * controlFor turns down just never says 'watching'. The returned stop is
 * called once per call.
 */
export function watchScreen(name: string, listener: Listener): (() => void) | null {
  if (!enabled) return null;
  let watch = watches.get(name);
  if (!watch) {
    watch = { name, listeners: new Set(), client: null, watching: false, unfit: false, done: false, ends: [], attempt: 0, retry: undefined, linger: undefined, outputAt: null };
    watches.set(name, watch);
    void connect(watch);
  }
  clearTimeout(watch.linger);
  watch.linger = undefined;
  watch.listeners.add(listener);
  if (watch.watching) listener('watching');
  const current = watch;
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    current.listeners.delete(listener);
    if (current.listeners.size > 0 || current.done) return;
    current.linger = setTimeout(() => finish(current), PANE_CONTROL_LINGER_MS);
    current.linger.unref?.();
  };
}

function attachedClient(name: string): ControlClient | null {
  const client = watches.get(name)?.client;
  return client?.attached ? client : null;
}

/** The screen through the session's control client; null when it has none attached (read it the usual way). */
export function readScreen(name: string, options: ScreenReadOptions = {}): Promise<string> | null {
  return attachedClient(name)?.capture(options) ?? null;
}

/** The screen's size through the session's control client; null when it has none attached. */
export function screenSize(name: string): Promise<ScreenSize | null> | null {
  return attachedClient(name)?.size() ?? null;
}

/** When the watched pane last printed (whole seconds, as screenActivity says it); null when not watched through a client or not since. */
export function screenActivity(name: string): number | null {
  const watch = watches.get(name);
  return watch?.client?.attached && watch.outputAt !== null ? Math.floor(watch.outputAt / 1000) : null;
}

/** Tests: the switch and tmux's version as given (undefined: as configured, asked of tmux). */
export function __setControlForTests(options: { enabled?: boolean; version?: string | null } = {}): void {
  enabled = options.enabled ?? TMUX_CONTROL;
  versionText = options.version === undefined ? null : Promise.resolve(options.version);
}

export function __resetControlForTests(): void {
  for (const watch of [...watches.values()]) finish(watch);
  watches.clear();
}
