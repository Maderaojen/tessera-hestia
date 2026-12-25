import type { TerminalKey } from '../contract/terminal.js';
import type { ScreenReadOptions } from '../multiplexer/index.js';
import type { PaneUpdate } from '../streams/pane-stream.js';
import { snapshotTransport } from './snapshot.js';

// The terminal transport seam (ADR 0060 決策 1): how a session's tmux pane
// reaches a client and what the client types reaches the pane — for the
// terminal view of any session and for a terminal session's input. Narrow
// on purpose: an output stream, input events, a resize, and flags for
// what an implementation can do, so the routes and the app ask the flags
// instead of knowing which one runs.
//
// One implementation today, the snapshot one (snapshot.ts: tmux
// capture-pane on a beat, send-keys and paste-buffer). A real terminal
// (node-pty running `tmux attach` per client, over a WebSocket to xterm.js
// on the desktop) would be a second one, chosen by terminalTransportFor
// from a setting, the host's ability and the client's platform (the phone
// keeps the snapshot: ADR 0055 決策 2). No setting exists while there is
// nothing to choose between.
//
// Not the CLI-driver seam: how a conversation drives its CLI (today its
// TUI in tmux, runtimes/types.ts RuntimeDriver; later an Agent SDK or
// `codex app-server`) is the runtime layer's, and doesn't go through here.

/** What a client sends: text (typed, then Enter unless `enter` is false), or one key. */
export type TerminalInput = { type: 'text'; text: string; enter: boolean } | { type: 'key'; key: TerminalKey };

export type TerminalTransportCapabilities = {
  // 'snapshot': whole screens, re-captured on a beat; 'stream': the
  // pane's bytes as they come (a real terminal's).
  output: 'snapshot' | 'stream';
  // 'events': text and the named keys of TERMINAL_KEYS; 'raw': any bytes
  // a terminal emulator sends (a real terminal's).
  input: 'events' | 'raw';
  // Whether a client's size can be given to the pane (the snapshot shows
  // the pane at the size tmux has).
  resize: boolean;
  // Where scrolling back reads from: 'tmux', its history (capture-pane
  // -S); 'client', the emulator's own buffer.
  scrollback: 'tmux' | 'client';
};

export type TerminalTransport = {
  id: 'snapshot';
  capabilities: TerminalTransportCapabilities;
  /**
   * Watches the pane: `listener` hears the current screen at once, then
   * every change (or an error once the pane is gone). Returns the stop.
   */
  output(tmuxName: string, opts: ScreenReadOptions, listener: (update: PaneUpdate) => void): () => void;
  /** Puts input into the pane. Throws when the pane is gone. */
  input(tmuxName: string, input: TerminalInput): Promise<void>;
  /** Only where capabilities.resize. */
  resize?(tmuxName: string, size: { cols: number; rows: number }): Promise<void>;
};

/** The transport a session's terminal goes through: the only one there is. */
export function terminalTransportFor(): TerminalTransport {
  return snapshotTransport;
}
