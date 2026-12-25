// tmux as Hestia's multiplexer (ADR 0079): the Multiplexer interface over
// the tmux commands in this folder, the only place that runs tmux for a
// session, each through run.ts: a session's life (sessions.ts), what tmux
// says of its pane (panes.ts), its screen (capture.ts), whether its CLI
// still runs (liveness.ts), its shell's context (shell-context.ts), typing
// into it (input.ts), launching a command line (launch-line.ts) and a
// watched screen through tmux's control mode (control.ts, ADR 0111). Its own
// server is TMUX_SOCKET (config.ts); sessions opened before that stay on
// the user's default server (useSessionServers).
import type { Multiplexer } from '../types.js';
import * as capture from './capture.js';
import * as control from './control.js';
import * as input from './input.js';
import * as launch from './launch-line.js';
import * as liveness from './liveness.js';
import * as panes from './panes.js';
import * as run from './run.js';
import * as sessions from './sessions.js';
import * as shell from './shell-context.js';

export function createTmuxMultiplexer(): Multiplexer {
  return {
    id: 'tmux',
    capabilities: { externalSessions: true, shellContext: true, screenEvents: true },
    maxTypedBytes: input.SEND_KEYS_MAX_BYTES,
    useSessionServers: (lookup) => run.useSessionSockets(lookup),
    serverRunning: (server) => sessions.serverRunning(server),
    scrubSecretEnv: () => sessions.scrubServerSecretEnv(),
    sessionRootPids: () => panes.paneRootPids(),
    openSession: (name, cwd, env) => sessions.newSession(name, cwd, env),
    closeSession: (name) => sessions.killSession(name),
    restartSession: (name, cwd) => sessions.respawnPane(name, cwd),
    sessionPresence: (name, options) => sessions.sessionPresence(name, options),
    sessionExists: (name) => sessions.sessionExists(name),
    listSessionNames: (alsoOwned) => sessions.listManagedSessionNames(alsoOwned),
    listOwnSessions: async () => (await sessions.listOwnSessions()).map(({ socket, ...session }) => ({ ...session, server: socket })),
    closeOwnSession: (name, server) => sessions.killSessionOn(name, server),
    sendKey: (name, key) => input.sendKey(name, key),
    sendEditKeys: (name, keys) => input.sendEditKeys(name, keys),
    typeText: (name, text) => input.typeText(name, text),
    submitText: (name, text, delay) => input.sendText(name, text, delay),
    submitPasted: (name, text, delay) => input.pasteText(name, text, delay),
    pasteText: (name, text) => input.pasteLiteral(name, text),
    runCommandLine: (name, argv) => launch.sendCommandLine(name, argv),
    commandLineEnded: (name) => launch.launchLineEnded(name),
    // A watched screen through its control client while one is attached; a
    // client that closes meanwhile hands the read back to today's capture.
    readScreen: (name, options) => fromControl(control.readScreen(name, options), () => capture.capturePane(name, options)),
    screenSize: (name) => fromControl(control.screenSize(name), () => panes.getPaneSize(name)),
    watchScreen: (name, onEvent) => control.watchScreen(name, onEvent),
    screenActivity: async (name) => control.screenActivity(name) ?? panes.getPaneActivity(name),
    foregroundCommand: (name) => panes.getPaneCurrentCommand(name),
    sessionLiveness: (name, expected) => liveness.getPaneLiveness(name, expected),
    runtimePid: (name, expected) => liveness.getPaneRuntimePid(name, expected),
    terminalDevice: (name) => panes.getPaneTty(name),
    paneId: (name) => panes.getPaneId(name),
    workingDirectory: (name) => panes.getPaneCurrentPath(name),
    commandShellContext: (name, signal) => shell.getCommandShellContext(name, signal),
  };
}

function fromControl<T>(read: Promise<T> | null, otherwise: () => Promise<T>): Promise<T> {
  if (!read) return otherwise();
  return read.catch((error: unknown) => {
    if (error instanceof control.ControlClosed) return otherwise();
    throw error;
  });
}
