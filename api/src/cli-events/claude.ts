import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { CliLifecycleEvent, CliLifecycleKind } from './types.js';

// Claude Code's side of the CLI lifecycle:
// the hook added to every launch (claude-hook.ts, through --settings like
// launch-context.ts) and the lines it writes turned into Hestia's own
// events. Goes by Claude Code's documented hook input only (hooks
// reference: `hook_event_name`, `prompt_id`, `stop_hook_active`,
// `last_assistant_message`, `background_tasks`, SessionStart's `source`,
// SessionEnd's `reason`); verified with 2.1.322
// (cli-version-alignment.md, test/compat/cli-events.test.ts).

/** The built hook (dist/src/cli-events/…js); none when run from source, so nothing is added. */
const HOOK_FILE = fileURLToPath(new URL('./claude-hook.js', import.meta.url));

const quote = (text: string) => `'${text.replace(/'/g, `'\\''`)}'`;

const HOOKED_EVENTS = ['UserPromptSubmit', 'Stop', 'StopFailure', 'PermissionRequest', 'SessionStart', 'SessionEnd'] as const;

/** Claude Code's settings carrying the hook for every event Hestia reads; null when the hook isn't built. */
export function claudeLifecycleSettings(dir: string, hookFile = HOOK_FILE, node = process.execPath): Record<string, unknown> | null {
  if (!existsSync(hookFile)) return null;
  const command = [node, hookFile, dir].map(quote).join(' ');
  // Not `async`: measured with 2.1.322, an async Stop hook is dropped when
  // the CLI exits right after (`-p`: 0 of 1 written, 3 of 3 without it).
  // It only appends a line, so the CLI waits a node start (~50 ms).
  const entry = [{ hooks: [{ type: 'command', command, timeout: 10 }] }];
  return { hooks: Object.fromEntries(HOOKED_EVENTS.map((event) => [event, entry])) };
}

const KIND: Record<string, CliLifecycleKind> = {
  UserPromptSubmit: 'turn_started',
  Stop: 'turn_ended',
  StopFailure: 'turn_failed',
  PermissionRequest: 'awaiting_permission',
  SessionStart: 'session_started',
  SessionEnd: 'session_ended',
};

/** One line the hook wrote, as Hestia's event; null for a line it can't read. */
export function claudeLifecycleEvent(line: string): CliLifecycleEvent | null {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  const kind = typeof rec.hook_event_name === 'string' ? KIND[rec.hook_event_name] : undefined;
  if (!kind || typeof rec.at !== 'string' || Number.isNaN(Date.parse(rec.at))) return null;
  return {
    kind,
    at: rec.at,
    promptId: typeof rec.prompt_id === 'string' ? rec.prompt_id : null,
    continued: rec.stop_hook_active === true,
    reply: typeof rec.last_assistant_message === 'string' ? rec.last_assistant_message : null,
    backgroundTasks: typeof rec.background_tasks === 'number' ? rec.background_tasks : 0,
    // SessionEnd's `reason`, SessionStart's `source` ('clear' for both on a /clear).
    cause: typeof rec.reason === 'string' && rec.hook_event_name === 'SessionEnd' ? rec.reason
      : typeof rec.source === 'string' && rec.hook_event_name === 'SessionStart' ? rec.source : null,
    pane: typeof rec.pane === 'string' ? rec.pane : null,
  };
}
