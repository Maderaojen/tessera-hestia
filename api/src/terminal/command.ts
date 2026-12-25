import * as registry from '../registry/index.js';
import * as multiplexer from '../multiplexer/index.js';
import type { ManagedSession } from '../records/types.js';
import { isTerminalSession } from './session.js';

// A terminal session's foreground program (`terminalCommand`, the DTO's
// `terminal.command`), for the lists and the header: what runs in its
// pane now (zsh, npm, vim, claude). Read once a poll pass from the pass's
// one list-panes (multiplexer/tmux/panes.ts readPane), written only when it changes; null
// once the tmux is gone.

export async function refreshTerminalCommand(session: ManagedSession): Promise<void> {
  if (!isTerminalSession(session)) return;
  const command = session.status === 'dead' ? null : await multiplexer.foregroundCommand(session.tmuxName);
  if ((session.terminalCommand ?? null) === command) return;
  await registry.updateSession(session.id, { terminalCommand: command });
}
