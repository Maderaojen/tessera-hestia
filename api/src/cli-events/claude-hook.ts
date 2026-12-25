import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { isMainModule } from '../programs/entry-point.js';

// Hestia's own lifecycle hook for every Claude Code it launches (claude.ts
// adds it to the launch's --settings): on UserPromptSubmit, Stop,
// StopFailure, PermissionRequest, SessionStart and SessionEnd it appends one line to
// `<dir>/<session_id>.jsonl`, which the backend reads (inbox.ts). Run by
// Claude Code as `node claude-hook.js <dir>` with the hook's JSON on stdin
// (Claude Code's documented hook input; real samples in
// test/fixtures/cli-events/). Only the fields Hestia goes by are kept —
// never the prompt's text. It writes a file and nothing else: no network,
// no answer on stdout. Whatever goes wrong it exits 0: a hook must never
// stop the user's session. SessionStart and SessionEnd also keep the tmux
// pane the CLI runs in (its TMUX_PANE): a /clear typed into the CLI ends
// one session id and starts another in the same pane, and that is how the
// backend tells which new one follows which (sync/typedClear.ts).

const EVENTS = new Set(['UserPromptSubmit', 'Stop', 'StopFailure', 'PermissionRequest', 'SessionStart', 'SessionEnd']);
const PANE = /^%\d{1,9}$/;
const SESSION_ID = /^[A-Za-z0-9-]{8,80}$/;
/** A reply longer than this is cut: what readers need is its end (the ledger's block). */
export const REPLY_LIMIT = 200_000;

/** The line kept for one hook input, or null when it isn't one of ours. */
export function lifecycleLine(input: unknown, at: string, pane?: string): { sessionId: string; line: string } | null {
  if (!input || typeof input !== 'object') return null;
  const raw = input as Record<string, unknown>;
  const event = raw.hook_event_name;
  const sessionId = raw.session_id;
  if (typeof event !== 'string' || !EVENTS.has(event) || typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) return null;
  const reply = typeof raw.last_assistant_message === 'string' ? raw.last_assistant_message : undefined;
  const kept: Record<string, unknown> = {
    at,
    hook_event_name: event,
    ...(typeof raw.prompt_id === 'string' ? { prompt_id: raw.prompt_id } : {}),
    ...(typeof raw.stop_hook_active === 'boolean' ? { stop_hook_active: raw.stop_hook_active } : {}),
    ...(reply !== undefined ? { last_assistant_message: reply.length > REPLY_LIMIT ? reply.slice(-REPLY_LIMIT) : reply } : {}),
    ...(Array.isArray(raw.background_tasks) ? { background_tasks: raw.background_tasks.length } : {}),
    ...(typeof raw.error === 'string' ? { error: raw.error } : {}),
    ...(typeof raw.reason === 'string' ? { reason: raw.reason } : {}),
    ...(typeof raw.source === 'string' ? { source: raw.source } : {}),
    ...((event === 'SessionStart' || event === 'SessionEnd') && pane && PANE.test(pane) ? { pane } : {}),
  };
  return { sessionId, line: `${JSON.stringify(kept)}\n` };
}

function main(): void {
  const dir = process.argv[2];
  if (!dir) return;
  let text = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk: string) => { text += chunk; });
  process.stdin.on('end', () => {
    try {
      const kept = lifecycleLine(JSON.parse(text), new Date().toISOString(), process.env.TMUX_PANE);
      if (!kept) return;
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      // One append per line: the backend reads whole lines only.
      appendFileSync(path.join(dir, `${kept.sessionId}.jsonl`), kept.line, { mode: 0o600 });
    } catch {
      // Says nothing: the CLI goes on without it.
    }
  });
}

if (isMainModule(import.meta.url)) {
  try {
    main();
  } catch {
    process.exit(0);
  }
}
