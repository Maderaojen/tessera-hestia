import type { ManagedSession } from '../records/types.js';

// Terminal sessions (contract/terminal.ts; docs/specs/terminal-session.md):
// made by 只開終端機, a shell in its tmux with no CLI of the app's. The
// kind is the record's (records/types.ts `sessionKind`), set when it is made: a CLI
// the user types into one runs there as any program does, until it begins a
// conversation, which makes the session that conversation's — once, never
// back (cli-conversation.ts, ADR 0080); a conversation session whose CLI
// exited stays a conversation session.

export function isTerminalSession(session: Pick<ManagedSession, 'sessionKind'>): boolean {
  return session.sessionKind === 'terminal';
}
