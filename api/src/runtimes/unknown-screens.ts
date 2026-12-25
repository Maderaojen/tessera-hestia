import { createHash } from 'node:crypto';
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { STATE_DIR } from '../config.js';

// A launch screen the app didn't recognise, kept as it was on the pane
// (ADR 0046 決策 7): the start of a new capture for the driver's catalog
// (test/fixtures/launch-screens/README.md), once its paths and names are
// replaced. Local to this host's state directory, never sent anywhere.

export const UNKNOWN_SCREENS_DIR = path.join(STATE_DIR, 'launch-screens', 'unknown');
// Kept at most; the oldest go first.
export const UNKNOWN_SCREENS_KEPT = 20;

/**
 * Writes the pane once per distinct screen (a file per content hash), and
 * says where in the log. Never throws: keeping it is a help, not a step.
 */
export async function keepUnknownScreen(input: { runtimeId: string; pane: string; dir?: string; now?: Date }): Promise<string | null> {
  const dir = input.dir ?? UNKNOWN_SCREENS_DIR;
  const hash = createHash('sha256').update(input.pane).digest('hex').slice(0, 12);
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const existing = (await readdir(dir)).filter((name) => name.endsWith('.txt')).sort();
    const known = existing.find((name) => name.endsWith(`-${hash}.txt`));
    if (known) return path.join(dir, known);
    const stamp = (input.now ?? new Date()).toISOString().replace(/[:.]/g, '-');
    const file = path.join(dir, `${stamp}-${input.runtimeId.replace(/[^a-z0-9-]/gi, '_')}-${hash}.txt`);
    await writeFile(file, input.pane, { mode: 0o600 });
    for (const old of existing.slice(0, Math.max(0, existing.length + 1 - UNKNOWN_SCREENS_KEPT))) {
      await rm(path.join(dir, old), { force: true });
    }
    console.warn(`[launch-screens] ${input.runtimeId} showed a screen the app doesn't recognise; kept at ${file}`);
    return file;
  } catch (err) {
    console.warn('[launch-screens] keeping an unrecognised screen failed', err);
    return null;
  }
}

/** keepUnknownScreen in the background, for a caller that doesn't wait on it. */
export function noteUnknownScreen(session: { runtimeId?: string | null }, runtime: { runtimeId: string } | undefined, pane: string): void {
  void keepUnknownScreen({ runtimeId: runtime?.runtimeId ?? session.runtimeId ?? 'unknown', pane });
}
