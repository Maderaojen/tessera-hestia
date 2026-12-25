// Settings added to a CLI's launches on its command line (a module's
// `cliSettings`, module-host/types.ts): Claude Code's `--settings`, a layer
// of its own over the account's settings — the user's settings files and
// CLAUDE.md are never written. What each contributor gives is read again at
// each launch and merged: `hooks` by event, each event's matchers one after
// another; any other key, the later one wins.

type Settings = Record<string, unknown>;
const contributors = new Map<string, (() => Settings | null)[]>();

/** Adds `contribute` to `runtimeId`'s launches until the returned function is called. */
export function addLaunchSettings(runtimeId: string, contribute: () => Settings | null): () => void {
  contributors.set(runtimeId, [...(contributors.get(runtimeId) ?? []), contribute]);
  return () => contributors.set(runtimeId, (contributors.get(runtimeId) ?? []).filter((other) => other !== contribute));
}

const isObject = (value: unknown): value is Settings => !!value && typeof value === 'object' && !Array.isArray(value);

export function mergeSettings(base: Settings, extra: Settings): Settings {
  const merged: Settings = { ...base };
  for (const [key, value] of Object.entries(extra)) {
    if (key === 'hooks' && isObject(value) && isObject(merged.hooks)) {
      const hooks: Settings = { ...merged.hooks };
      for (const [event, matchers] of Object.entries(value)) {
        const before = hooks[event];
        hooks[event] = Array.isArray(before) && Array.isArray(matchers) ? [...before, ...matchers] : matchers;
      }
      merged.hooks = hooks;
    } else {
      merged[key] = value;
    }
  }
  return merged;
}

/** Every contributor's settings for `runtimeId`'s launch, merged; null when none gives any. One failing is left out. */
export function launchSettings(runtimeId: string): Settings | null {
  let merged: Settings | null = null;
  for (const contribute of contributors.get(runtimeId) ?? []) {
    let given: Settings | null = null;
    try {
      given = contribute();
    } catch (err) {
      console.error(`[launch] settings for ${runtimeId} failed`, err);
    }
    if (given) merged = mergeSettings(merged ?? {}, given);
  }
  return merged;
}

/**
 * The launch's arguments with `settings` given by `flag`: merged into the
 * one the arguments already pass (yolo's own `--settings`), else added
 * last. A native profile whose own arguments pass the flag keeps its own:
 * two of them would leave which one counts to the CLI.
 */
export function withLaunchSettings(args: readonly string[], flag: string, settings: Settings | null, profileArgs: readonly string[] = []): string[] {
  if (!settings || profileArgs.some((arg) => arg === flag || arg.startsWith(`${flag}=`))) return [...args];
  const at = args.indexOf(flag);
  if (at < 0 || at + 1 >= args.length) return [...args, flag, JSON.stringify(settings)];
  let base: Settings = {};
  try {
    const parsed: unknown = JSON.parse(args[at + 1]!);
    if (isObject(parsed)) base = parsed;
  } catch {
    // Not JSON (a file's path): left as it is, ours added after it.
    return [...args, flag, JSON.stringify(settings)];
  }
  const next = [...args];
  next[at + 1] = JSON.stringify(mergeSettings(base, settings));
  return next;
}
