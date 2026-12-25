import { readFileSync } from 'node:fs';

/** The settings a launch's argv passes with --settings: the file it names (runtimes/launch-settings-file.ts), or inline JSON. */
export function settingsOf(argv: readonly string[] | undefined): Record<string, unknown> | null {
  const at = argv?.indexOf('--settings') ?? -1;
  if (at < 0) return null;
  const value = argv![at + 1]!;
  return JSON.parse(value.trimStart().startsWith('{') ? value : readFileSync(value, 'utf8')) as Record<string, unknown>;
}
