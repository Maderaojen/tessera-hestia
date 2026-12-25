import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { COMMAND_NAME } from '../config.js';
import { addLaunchSettings } from './launch-settings.js';

// What Hestia itself tells every CLI it launches, before the user's first
// message: that the user's "session" is a Hestia 工作階段, not the CLI's
// own session (docs/reference/terminology.md). For Claude Code, a
// SessionStart hook (claude-session-start-hook.ts) in the launch's
// --settings, alongside what modules add (launch-settings.ts), so it
// reaches every launch path: new 工作階段, new conversation, resume,
// handoff, delegate, branch line. Claude Code runs it with any SessionStart
// hooks of the user's own settings (hooks of every settings source run).
// A native profile whose own arguments pass --settings gets none of it
// (withLaunchSettings). Codex: not told yet (TODO.md, cli-version-alignment.md).

/** The built hook (dist/src/runtimes/…js); none when run from source, so nothing is added. */
const HOOK_FILE = fileURLToPath(new URL('./claude-session-start-hook.js', import.meta.url));

/** Single quotes for the shell Claude Code runs a hook's command in. */
const quote = (text: string) => `'${text.replace(/'/g, `'\\''`)}'`;

/** Claude Code's settings carrying the hook; null when the hook isn't built. */
export function claudeLaunchContext(hookFile = HOOK_FILE, commandName = COMMAND_NAME, node = process.execPath): Record<string, unknown> | null {
  if (!existsSync(hookFile)) return null;
  const command = [node, hookFile, commandName].map(quote).join(' ');
  return { hooks: { SessionStart: [{ hooks: [{ type: 'command', command, timeout: 10 }] }] } };
}

/** Adds it to Claude Code's launches; main.ts calls it once. */
export function registerLaunchContext(): () => void {
  return addLaunchSettings('claude-code', () => claudeLaunchContext());
}
