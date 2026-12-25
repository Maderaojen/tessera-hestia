// The terminal multiplexer, in Hestia's own words (ADR 0079): what keeps
// each session's terminal running in the background, takes its input and
// shows its screen. tmux is one implementation (multiplexer/tmux/); which
// one runs is HESTIA_MULTIPLEXER (multiplexer/registry.ts). Nothing outside
// src/multiplexer/ imports an implementation: only this file and index.ts
// (scripts/check-multiplexer-boundary.mjs).
//
// A session is named by the multiplexer's name for it (the record's
// `tmuxName`, a name kept from before this interface). A `server` is the
// multiplexer's own background program a session lives on, an opaque
// string (null: the user's default one); Hestia only remembers which one
// each session is on (useSessionServers).
import type { ControlKey } from '../contract/sessions.js';

/** What only some multiplexers can do; a feature that needs one is left out where it is false. */
export type MultiplexerCapabilities = {
  /** Sessions opened outside Hestia can be moved in (external-tmux/). */
  externalSessions: boolean;
  /** The shell environment a session's commands run with can be read (commandShellContext). */
  shellContext: boolean;
  /** A watched screen can say when it changed (watchScreen), so a view needn't read it every beat (ADR 0111). */
  screenEvents: boolean;
};

export type MultiplexerCapability = keyof MultiplexerCapabilities;

// Keys that scroll a full-screen CLI's own view (sync/paneScroll.ts), kept
// out of CONTROL_KEYS (contract/sessions.ts): /respond can't send them, so
// every scroll goes through the one place that always brings the view back
// down. Which key does what is the runtime's (RuntimeDriver.paneScroll),
// verified per CLI version. Hestia's key names (spelled as CONTROL_KEYS
// are, which borrowed tmux's spelling); each implementation translates.
export const SCROLL_KEYS = ['PPage', 'C-End'] as const;
export type ScrollKey = (typeof SCROLL_KEYS)[number];

// Keys that edit what is typed in a CLI's input box (RuntimeDriver.inputBox
// clearKeys), kept out of CONTROL_KEYS like the scroll keys: only the app's
// own emptying of the box sends them. C-u: clear the line; BSpace: one back.
export type EditKey = 'C-u' | 'BSpace';

/** 'gone' only when the multiplexer itself says so; any other failure is 'unknown', never to be read as gone. */
export type SessionPresence = 'present' | 'gone' | 'unknown';

/** Whether the CLI a session was started for still runs in it ('dead': a shell is back in front). */
export type SessionLiveness = 'alive' | 'dead' | 'unknown';

export type ScreenReadOptions = {
  // ANSI escape codes for color/attributes, for the frontend's read-only
  // terminal view to render. Plain text without this (the default) is what
  // the human-in-the-loop detection uses internally.
  ansi?: boolean;
  // How many lines of scrollback to reach back into, beyond the visible
  // screen. Omitted: just the current screen, at its real size.
  history?: number;
  // Read over and over (a terminal view's beat): a screen the multiplexer
  // can tell hasn't changed may be answered from its last read of it.
  polled?: boolean;
};

// The screen's current real size (a terminal attached to the session can
// change it). `alternate`: the program draws a full-screen view (the
// terminal's alternate screen), which keeps no history: going back means
// asking the program itself (sync/paneScroll.ts).
export type ScreenSize = { cols: number; rows: number; alternate: boolean };

/**
 * What a watched screen says (watchScreen, ADR 0111): 'watching' once it
 * tells of its changes (a view stops reading it every beat), 'changed'
 * when it did, 'polling' once it can't any more (the view reads it every
 * beat again).
 */
export type ScreenEvent = 'watching' | 'changed' | 'polling';

/** A CLI's process names: the executables, and the wrappers it may run under (npm's `node`). */
export type RuntimeProcesses = { commands: string[]; wrappers: string[] };

/** One of this install's own sessions (its prefix and an id), with when it began, what it runs in front and the server it is on. */
export type OwnSession = { name: string; createdAt: number; command: string; server: string };

/** Which server a session is on; set once at start-up from the registry (main.ts). */
export type SessionServerLookup = (name: string) => Promise<string | null>;

export type CommandShellContext = { shell: string; env: NodeJS.ProcessEnv };

export type InputKey = ControlKey | ScrollKey;

export type Multiplexer = {
  readonly id: string;
  readonly capabilities: MultiplexerCapabilities;
  /** Text longer than this (bytes) goes in as one paste rather than typed (terminal/snapshot.ts). */
  readonly maxTypedBytes: number;

  useSessionServers(lookup: SessionServerLookup): void;
  /** Whether a server is up: this install's own unless one is named (null: the default one); null when it can't tell. */
  serverRunning(server?: string | null): Promise<boolean | null>;
  /** Clear the API's secrets from the servers already running. */
  scrubSecretEnv(): Promise<void>;
  /** Every session's root process id on the servers this install uses, with the session's name. */
  sessionRootPids(): Promise<Map<number, string>>;

  /** Open a session running the login shell in `cwd`; `env` is set on the session, so every CLI started in it sees it. */
  openSession(name: string, cwd: string, env?: Record<string, string>): Promise<void>;
  /** End a session; best-effort, a session already gone is fine. */
  closeSession(name: string): Promise<void>;
  /** Kill what runs in the session and start a fresh shell in `cwd`, keeping the session. */
  restartSession(name: string, cwd: string): Promise<void>;
  /**
   * Whether the session exists. `fresh`: asked of the multiplexer now, never
   * answered from a poll pass's shared list — for a decision that ends a
   * session (services/sessions.ts reconcileWithTmux).
   */
  sessionPresence(name: string, options?: { fresh?: boolean }): Promise<SessionPresence>;
  sessionExists(name: string): Promise<boolean>;
  /** Every session this install manages: its prefix, or one of `alsoOwned`; on its own server, and on another only while a session of `alsoOwned` is on it. Throws when the multiplexer can't say. */
  listSessionNames(alsoOwned?: ReadonlySet<string>): Promise<string[]>;
  /** This install's own sessions on its own server, for the clean-up of sessions no record names. */
  listOwnSessions(): Promise<OwnSession[]>;
  /** End one session listed by listOwnSessions, on the server it was listed on. */
  closeOwnSession(name: string, server: string): Promise<void>;

  sendKey(name: string, key: InputKey): Promise<void>;
  /** Several edit keys, pressed in order. */
  sendEditKeys(name: string, keys: readonly EditKey[]): Promise<void>;
  /** Literal characters, not submitted. */
  typeText(name: string, text: string): Promise<void>;
  /** Literal characters, then Enter after `submitDelayMs`; long text goes in as one paste. */
  submitText(name: string, text: string, submitDelayMs?: number): Promise<void>;
  /** One paste, then Enter after `submitDelayMs`. */
  submitPasted(name: string, text: string, submitDelayMs?: number): Promise<void>;
  /** One paste the way a terminal pastes, nothing more. */
  pasteText(name: string, text: string): Promise<void>;
  /** Run a command line in the session's shell, marked so commandLineEnded can tell when it returned. */
  runCommandLine(name: string, argv: string[]): Promise<void>;
  /** Whether the last runCommandLine line has run and returned; null when unreadable. */
  commandLineEnded(name: string): Promise<boolean | null>;

  /** The screen's text; throws when the session is gone. */
  readScreen(name: string, options?: ScreenReadOptions): Promise<string>;
  /** null when the session is gone. */
  screenSize(name: string): Promise<ScreenSize | null>;
  /**
   * Follow a screen while someone watches it (with the screenEvents
   * capability): `onEvent` hears when it changed. Null when it can't
   * (switched off): read it every beat. The returned stop is called once.
   */
  watchScreen?(name: string, onEvent: (event: ScreenEvent) => void): (() => void) | null;
  /** When the screen last had output (whole seconds since the epoch), when it is known without asking the multiplexer again (a poll pass's reading, a watched screen's last change); null otherwise. */
  screenActivity(name: string): Promise<number | null>;
  /** The foreground program's name ("claude", or a shell once the CLI exited); null when the session is gone. */
  foregroundCommand(name: string): Promise<string | null>;
  sessionLiveness(name: string, expected: RuntimeProcesses): Promise<SessionLiveness>;
  /** The one process of `expected.commands` running in the session; null when none or several. */
  runtimePid(name: string, expected: RuntimeProcesses): Promise<number | null>;
  /** The session's terminal device (/dev/…); null when gone or none. */
  terminalDevice(name: string): Promise<string | null>;
  /** The multiplexer's own id of the session's pane (tmux: `%3`), the way a CLI inside names it; null when gone or none. */
  paneId(name: string): Promise<string | null>;
  workingDirectory(name: string): Promise<string | null>;
  /** The shell and environment the session's commands run with; null when unknown (or without the shellContext capability). */
  commandShellContext(name: string, signal: AbortSignal): Promise<CommandShellContext | null>;
}

// What a session falls back to once the CLI in it exits.
export const SHELL_COMMANDS = ['bash', 'zsh', 'sh', 'fish', 'dash'];

/** Whether a session's foreground command is a shell: the CLI it ran is gone. */
export function isShellCommand(command: string): boolean {
  return SHELL_COMMANDS.includes(command);
}
