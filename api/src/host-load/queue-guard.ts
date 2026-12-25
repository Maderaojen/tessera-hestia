import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { probePath } from '../programs/probe-path.js';
import { addLaunchSettings } from '../runtimes/launch-settings.js';
import { findQueueTool, heavyRunGuardCommand } from './tessera-queue.js';

// The host's queue guard (tessera-fleet ADR 0015, Hestia ticket Q-T1031):
// test and build environments belong to heavy-run and fleet, so a session
// Hestia launches, in any project, doesn't start a test run, a build, a
// simulator or a long-running server itself. heavy-run's own PreToolUse hook
// (`heavy-run guard --hook`) reads each Bash command and denies those with
// how to submit them (heavy-run, fleet, `heavy-run serve` for a server); the
// rules are tessera-fleet's (its policy's environments.commands), not here.
// Added to every Claude Code launch's --settings beside the modules' hooks
// (launch-settings.ts) only when this host has heavy-run and its bootstrap
// hasn't already put the guard in the user's settings (both looked for at
// each launch): a host without heavy-run gets nothing, and one with the
// global install isn't asked twice per command. The hook says nothing and lets
// the command go on when anything goes wrong (heavy-run's guard). The
// command line itself is tessera-queue.ts's (the adapter to its programs).
// Every CLI, not only Claude Code, is also launched with HEAVY_RUN_SESSION
// naming its session (runtimes/launch.ts), for heavy-run's records.

/** heavy-run's path, or null. */
export const findHeavyRun = (searchPath = probePath()) => findQueueTool('heavy-run', searchPath);

// The global install (dev-platform#213): host-config's bootstrap runs
// dev-platform's principles/install-hooks for every Claude Code config
// folder on the host (the default ~/.claude and each launch source's
// account folders), from its one list principles/hooks.json. Its
// entries start with `: dev-platform-hook=<id>;` (the list's own `about`
// says so; not a versioned interface, so the compatibility test reads a
// real sample, fixtures/dev-platform-hooks). The signal read is the default
// folder's settings.json, the one a native launch uses (Hestia unsets
// CLAUDE_CONFIG_DIR for it, claude-code.ts): bootstrap writes it with every
// other folder, and a source's account folder isn't known here. Anything
// unreadable or without the mark reads as "not installed", so the doubt
// goes to running the guard twice, never to running it not at all.
const GLOBAL_GUARD_MARK = ': dev-platform-hook=heavy-run-guard;';

/** The user's Claude Code settings a native launch reads. */
const userClaudeSettings = () => path.join(os.homedir(), '.claude', 'settings.json');

/** Whether `settingsFile`'s PreToolUse hooks carry dev-platform's global guard. */
export function globalGuardInstalled(settingsFile = userClaudeSettings()): boolean {
  let settings: unknown;
  try {
    settings = JSON.parse(readFileSync(settingsFile, 'utf8'));
  } catch {
    return false;
  }
  const groups: unknown = (settings as { hooks?: { PreToolUse?: unknown } } | null)?.hooks?.PreToolUse;
  if (!Array.isArray(groups)) return false;
  return (groups as unknown[]).some((group) => {
    const hooks: unknown = (group as { hooks?: unknown } | null)?.hooks;
    return Array.isArray(hooks) && (hooks as unknown[]).some((hook) => {
      const command: unknown = (hook as { command?: unknown } | null)?.command;
      return typeof command === 'string' && command.startsWith(GLOBAL_GUARD_MARK);
    });
  });
}

/** Claude Code's settings carrying the guard; null without heavy-run, or when the user's settings already carry it. */
export function claudeQueueGuard(heavyRun = findHeavyRun(), userSettings = userClaudeSettings()): Record<string, unknown> | null {
  if (!heavyRun || globalGuardInstalled(userSettings)) return null;
  const command = heavyRunGuardCommand(heavyRun);
  return { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command, timeout: 10 }] }] } };
}

/** Adds it to Claude Code's launches; main.ts calls it once. */
export function registerQueueGuard(): () => void {
  return addLaunchSettings('claude-code', () => claudeQueueGuard());
}
