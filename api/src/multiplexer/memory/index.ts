// A multiplexer that lives in memory and runs nothing (ADR 0079): for tests,
// and the second implementation that keeps the interface honest. A session
// is a list of screen lines and the line being typed; what is submitted
// becomes a line on the screen, the way a shell echoes it. Nothing runs, so
// the foreground command is always the shell and a CLI is never alive.
// HESTIA_MULTIPLEXER=memory picks it: sessions open, but no CLI starts.
import { SESSION_PREFIX } from '../../config.js';
import { UUID_SHAPE } from '../../records/ids.js';
import type { EditKey, InputKey, Multiplexer, ScreenReadOptions } from '../types.js';

const SHELL = 'sh';
const COLS = 133;
const ROWS = 40;

type MemorySession = { cwd: string; env: Record<string, string>; lines: string[]; typing: string; createdAt: number; launchEnded: boolean | null };

export type MemoryMultiplexerOptions = { prefix?: string; now?: () => number };

export function createMemoryMultiplexer(options: MemoryMultiplexerOptions = {}): Multiplexer {
  const prefix = options.prefix ?? SESSION_PREFIX;
  const now = options.now ?? Date.now;
  const sessions = new Map<string, MemorySession>();
  const own = (name: string) => name.startsWith(prefix) && UUID_SHAPE.test(name.slice(prefix.length));
  const find = (name: string): MemorySession | null => sessions.get(name) ?? null;
  const need = (name: string): MemorySession => {
    const session = find(name);
    if (!session) throw new Error(`no session ${name}`);
    return session;
  };
  const submit = (session: MemorySession, text: string) => {
    session.lines.push(session.typing + text);
    session.typing = '';
  };
  const paste = (session: MemorySession, text: string) => {
    const [first, ...rest] = text.split('\n');
    session.typing += first ?? '';
    for (const line of rest) {
      submit(session, '');
      session.typing = line;
    }
  };
  const press = (session: MemorySession, key: InputKey | EditKey) => {
    if (key === 'Enter') submit(session, '');
    else if (key === 'C-c' || key === 'C-u') session.typing = '';
    else if (key === 'BSpace') session.typing = session.typing.slice(0, -1);
  };
  const screen = (session: MemorySession, opts?: ScreenReadOptions) => {
    const all = [...session.lines, session.typing];
    const visible = all.slice(-(ROWS + (opts?.history ?? 0)));
    return `${visible.join('\n')}\n`;
  };

  return {
    id: 'memory',
    capabilities: { externalSessions: false, shellContext: false, screenEvents: false },
    maxTypedBytes: 8 * 1024,
    useSessionServers: () => undefined,
    serverRunning: async () => true,
    scrubSecretEnv: async () => undefined,
    sessionRootPids: async () => new Map(),
    openSession: async (name, cwd, env = {}) => {
      if (sessions.has(name)) throw new Error(`duplicate session ${name}`);
      sessions.set(name, { cwd, env: { ...env }, lines: [], typing: '', createdAt: now(), launchEnded: null });
    },
    closeSession: async (name) => { sessions.delete(name); },
    restartSession: async (name, cwd) => {
      const session = need(name);
      Object.assign(session, { cwd, lines: [], typing: '', launchEnded: null });
    },
    sessionPresence: async (name) => (sessions.has(name) ? 'present' : 'gone'),
    sessionExists: async (name) => sessions.has(name),
    listSessionNames: async (alsoOwned = new Set()) => [...sessions.keys()].filter((name) => own(name) || alsoOwned.has(name)),
    listOwnSessions: async () => [...sessions].filter(([name]) => own(name))
      .map(([name, session]) => ({ name, createdAt: session.createdAt, command: SHELL, server: 'memory' })),
    closeOwnSession: async (name) => { sessions.delete(name); },
    sendKey: async (name, key) => press(need(name), key),
    sendEditKeys: async (name, keys) => { const session = need(name); for (const key of keys) press(session, key); },
    typeText: async (name, text) => { need(name).typing += text; },
    submitText: async (name, text) => {
      const session = need(name);
      if (text.includes('\n')) { paste(session, text); submit(session, ''); } else submit(session, text);
    },
    submitPasted: async (name, text) => { const session = need(name); paste(session, text); submit(session, ''); },
    pasteText: async (name, text) => paste(need(name), text),
    // Nothing runs the line, so it never returns: a launch is judged by time alone, as without the mark.
    runCommandLine: async (name, argv) => { const session = need(name); submit(session, argv.join(' ')); session.launchEnded = false; },
    commandLineEnded: async (name) => find(name)?.launchEnded ?? null,
    readScreen: async (name, opts) => screen(need(name), opts),
    screenSize: async (name) => (sessions.has(name) ? { cols: COLS, rows: ROWS, alternate: false } : null),
    screenActivity: async () => null,
    foregroundCommand: async (name) => (sessions.has(name) ? SHELL : null),
    sessionLiveness: async (name, expected) => (!sessions.has(name) ? 'unknown' : expected.commands.includes(SHELL) ? 'alive' : 'dead'),
    runtimePid: async () => null,
    terminalDevice: async () => null,
    paneId: async () => null,
    workingDirectory: async (name) => find(name)?.cwd ?? null,
    commandShellContext: async () => null,
  };
}
