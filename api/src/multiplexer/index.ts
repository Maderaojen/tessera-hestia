// The one way into the terminal multiplexer (ADR 0079): each function hands
// the call to the implementation this run uses (registry.ts). Everything
// outside src/multiplexer/ imports this file (and types.ts) only, never an
// implementation, and runs no tmux of its own
// (scripts/check-multiplexer-boundary.mjs). Tests replace this module
// (vi.mock) or the implementation (useMultiplexer).
import type { MultiplexerMeta } from '../contract/meta.js';
import { activeMultiplexer } from './registry.js';
import type {
  CommandShellContext, EditKey, InputKey, MultiplexerCapabilities, OwnSession, RuntimeProcesses, ScreenEvent, ScreenReadOptions, ScreenSize,
  SessionLiveness, SessionPresence, SessionServerLookup,
} from './types.js';

export { isShellCommand, SCROLL_KEYS } from './types.js';
export type {
  CommandShellContext, EditKey, InputKey, MultiplexerCapabilities, OwnSession, RuntimeProcesses, ScreenEvent, ScreenReadOptions, ScreenSize, ScrollKey,
  SessionLiveness, SessionPresence, SessionServerLookup,
} from './types.js';
export { activeMultiplexer, MULTIPLEXER_IDS, MultiplexerError, useMultiplexer } from './registry.js';

const mux = activeMultiplexer;

export const multiplexerId = (): string => mux().id;
export const multiplexerCapabilities = (): MultiplexerCapabilities => mux().capabilities;
export const maxTypedBytes = (): number => mux().maxTypedBytes;
/** What GET /meta says of the multiplexer: its id and the capabilities it has, by their wire names. */
export function multiplexerMeta(): MultiplexerMeta {
  const { id, capabilities } = mux();
  return {
    id,
    capabilities: [...(capabilities.externalSessions ? ['external_sessions' as const] : []), ...(capabilities.shellContext ? ['shell_context' as const] : [])],
  };
}

export const useSessionServers = (lookup: SessionServerLookup): void => mux().useSessionServers(lookup);
export const serverRunning = (server?: string | null): Promise<boolean | null> => mux().serverRunning(server);
export const scrubSecretEnv = (): Promise<void> => mux().scrubSecretEnv();
export const sessionRootPids = (): Promise<Map<number, string>> => mux().sessionRootPids();

export const openSession = (name: string, cwd: string, env?: Record<string, string>): Promise<void> => mux().openSession(name, cwd, env);
export const closeSession = (name: string): Promise<void> => mux().closeSession(name);
export const restartSession = (name: string, cwd: string): Promise<void> => mux().restartSession(name, cwd);
export const sessionPresence = (name: string, options?: { fresh?: boolean }): Promise<SessionPresence> => mux().sessionPresence(name, options);
export const sessionExists = (name: string): Promise<boolean> => mux().sessionExists(name);
export const listSessionNames = (alsoOwned?: ReadonlySet<string>): Promise<string[]> => mux().listSessionNames(alsoOwned);
export const listOwnSessions = (): Promise<OwnSession[]> => mux().listOwnSessions();
export const closeOwnSession = (name: string, server: string): Promise<void> => mux().closeOwnSession(name, server);

export const sendKey = (name: string, key: InputKey): Promise<void> => mux().sendKey(name, key);
export const sendEditKeys = (name: string, keys: readonly EditKey[]): Promise<void> => mux().sendEditKeys(name, keys);
export const typeText = (name: string, text: string): Promise<void> => mux().typeText(name, text);
export const submitText = (name: string, text: string, submitDelayMs?: number): Promise<void> => mux().submitText(name, text, submitDelayMs);
export const submitPasted = (name: string, text: string, submitDelayMs?: number): Promise<void> => mux().submitPasted(name, text, submitDelayMs);
export const pasteText = (name: string, text: string): Promise<void> => mux().pasteText(name, text);
export const runCommandLine = (name: string, argv: string[]): Promise<void> => mux().runCommandLine(name, argv);
export const commandLineEnded = (name: string): Promise<boolean | null> => mux().commandLineEnded(name);

export const readScreen = (name: string, options?: ScreenReadOptions): Promise<string> => mux().readScreen(name, options);
export const screenSize = (name: string): Promise<ScreenSize | null> => mux().screenSize(name);
/** Null when the multiplexer can't follow the screen (no screenEvents, or switched off): read it every beat. */
export const watchScreen = (name: string, onEvent: (event: ScreenEvent) => void): (() => void) | null => mux().watchScreen?.(name, onEvent) ?? null;
export const screenActivity = (name: string): Promise<number | null> => mux().screenActivity(name);
export const foregroundCommand = (name: string): Promise<string | null> => mux().foregroundCommand(name);
export const sessionLiveness = (name: string, expected: RuntimeProcesses): Promise<SessionLiveness> => mux().sessionLiveness(name, expected);
export const runtimePid = (name: string, expected: RuntimeProcesses): Promise<number | null> => mux().runtimePid(name, expected);
export const terminalDevice = (name: string): Promise<string | null> => mux().terminalDevice(name);
export const paneId = (name: string): Promise<string | null> => mux().paneId(name);
export const workingDirectory = (name: string): Promise<string | null> => mux().workingDirectory(name);
export const commandShellContext = (name: string, signal: AbortSignal): Promise<CommandShellContext | null> => mux().commandShellContext(name, signal);
