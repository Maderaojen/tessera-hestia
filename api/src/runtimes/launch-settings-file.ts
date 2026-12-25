// The settings a launch passes (launch-settings.ts) go in a file, and the
// command line carries only its path: Claude Code's `--settings` takes a
// file or a JSON string (`claude --help`, 2.1.330). Inline, the hooks'
// JSON made the line typed into the pane's shell about 3 KB, past the
// terminal's line limit (tmux/launch-line.ts CANONICAL_LINE_BYTES) and on its
// way to send-keys' own (SEND_KEYS_MAX_BYTES), and left in the shell's
// history and scrollback.
//
// Each file is named by its content's hash and never changed: a launch
// line kept to run later (a pending /clear's launchArgv) or a CLI that
// reads its settings again finds the same file. Using one again refreshes
// its time; one unused for KEEP_MS is removed. Only this user can read
// them (0600 in a 0700 folder). When the file can't be written, the
// settings stay inline: the launch still works, as it did before.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomicSync } from '@maderaojen/json-file-store';
import { STATE_DIR } from '../config.js';

export const LAUNCH_SETTINGS_DIR = path.join(STATE_DIR, 'launch-settings');
const KEEP_MS = 30 * 24 * 60 * 60_000;
const PRUNE_EVERY_MS = 24 * 60 * 60_000;

const prunedAt = new Map<string, number>();

/** Where `json` is kept for a launch to pass by path; null when it can't be written. */
export function launchSettingsFile(json: string, dir = LAUNCH_SETTINGS_DIR, now = Date.now()): string | null {
  const file = path.join(dir, `${createHash('sha256').update(json).digest('hex').slice(0, 32)}.json`);
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (now - (prunedAt.get(dir) ?? -Infinity) >= PRUNE_EVERY_MS) {
      prunedAt.set(dir, now);
      prune(dir, now);
    }
    if (readOrNull(file) === json) {
      const at = new Date(now);
      fs.utimesSync(file, at, at);
      return file;
    }
    writeFileAtomicSync(file, json, { mode: 0o600 });
    return file;
  } catch (err) {
    console.error('[launch] launch_settings_file_failed: settings stay on the command line', err);
    return null;
  }
}

/**
 * `args` with each inline JSON value of `flag` moved into a file and passed
 * by its path. A value that is already a path is left as it is.
 */
export function settingsByFile(args: readonly string[], flag: string, write: (json: string) => string | null = launchSettingsFile): string[] {
  return args.map((arg, at) => {
    if (at === 0 || args[at - 1] !== flag || !arg.trimStart().startsWith('{')) return arg;
    return write(arg) ?? arg;
  });
}

function readOrNull(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

function prune(dir: string, now: number): void {
  for (const name of fs.readdirSync(dir)) {
    const file = path.join(dir, name);
    try {
      if (now - fs.statSync(file).mtimeMs > KEEP_MS) fs.rmSync(file, { force: true });
    } catch {
      // Gone already, or another launch's: the next prune sees it again.
    }
  }
}
