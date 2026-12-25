import { open, readdir, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { claudeLifecycleEvent } from './claude.js';
import { isTurnEnd, isTurnEvent, type CliLifecycleEvent } from './types.js';

// The lifecycle events each CLI's hook wrote:
// one file per CLI session (`<dir>/<provider>/<provider session id>.jsonl`),
// read again only from where the last read stopped. A file, not a request:
// written while the backend restarts, it is all still there. What a turn
// looks like from them (turnView) is plain logic over the events, for the
// turn machine (polling/index.ts) and the turn-ended watch (module-host).

type Parse = (line: string) => CliLifecycleEvent | null;
const PARSERS: Record<string, Parse> = { claude: claudeLifecycleEvent };

/** Whether `provider`'s CLI tells its lifecycle through hooks Hestia adds. */
export const hasLifecycleHooks = (provider: string | null | undefined): boolean => !!provider && provider in PARSERS;

type Cached = { offset: number; events: CliLifecycleEvent[]; partial: string };
const cache = new Map<string, Cached>();
/** Events kept per CLI session; older ones say nothing about the turn going now. */
const KEPT = 400;

export function lifecycleFile(dir: string, provider: string, providerSessionId: string): string {
  return path.join(dir, provider, `${providerSessionId}.jsonl`);
}

/** The events of one CLI session, oldest first; [] when its hook never wrote. */
export async function readLifecycle(dir: string, provider: string, providerSessionId: string): Promise<CliLifecycleEvent[]> {
  const parse = PARSERS[provider];
  if (!parse || !/^[A-Za-z0-9-]{8,80}$/.test(providerSessionId)) return [];
  const file = lifecycleFile(dir, provider, providerSessionId);
  let size: number;
  try {
    size = (await stat(file)).size;
  } catch {
    cache.delete(file);
    return [];
  }
  let cached = cache.get(file);
  // Replaced or cut short: read it again from the start.
  if (!cached || size < cached.offset) cached = { offset: 0, events: [], partial: '' };
  if (size > cached.offset) {
    const handle = await open(file, 'r');
    try {
      const buffer = Buffer.alloc(size - cached.offset);
      await handle.read(buffer, 0, buffer.length, cached.offset);
      const lines = (cached.partial + buffer.toString('utf8')).split('\n');
      const partial = lines.pop() ?? '';
      const fresh = lines.map(parse).filter((event): event is CliLifecycleEvent => !!event);
      cached = { offset: size, events: [...cached.events, ...fresh].slice(-KEPT), partial };
    } finally {
      await handle.close();
    }
  }
  cache.set(file, cached);
  return cached.events;
}

/** The CLI sessions of `provider` whose hook wrote at or after `sinceMs`, with their events (oldest first). */
export async function lifecycleWrittenSince(dir: string, provider: string, sinceMs: number): Promise<{ providerSessionId: string; events: CliLifecycleEvent[] }[]> {
  if (!PARSERS[provider]) return [];
  let names: string[];
  try {
    names = await readdir(path.join(dir, provider));
  } catch {
    return [];
  }
  const found: { providerSessionId: string; events: CliLifecycleEvent[] }[] = [];
  for (const name of names) {
    const id = name.endsWith('.jsonl') ? name.slice(0, -'.jsonl'.length) : '';
    if (!/^[A-Za-z0-9-]{8,80}$/.test(id)) continue;
    const written = await stat(path.join(dir, provider, name)).then((info) => info.mtimeMs, () => 0);
    if (written < sinceMs) continue;
    found.push({ providerSessionId: id, events: await readLifecycle(dir, provider, id).catch(() => []) });
  }
  return found;
}

/** How far a hook's clock may run ahead of the send that opened the turn. */
export const START_SLACK_MS = 2_000;

export type TurnView = {
  /** The CLI's hook has written for this session: its word counts over guesses. */
  hooksSeen: boolean;
  /** The start of the turn opened at `since` (or later), when the hook told it. */
  started: CliLifecycleEvent | null;
  /** That turn's end (the latest, when a stop hook made it go on); null while it goes. */
  ended: CliLifecycleEvent | null;
  /** By the hook, a turn is going right now: its last start came after its last end. */
  openNow: boolean;
  /** The latest end of any turn. */
  lastEnd: CliLifecycleEvent | null;
};

const ms = (event: CliLifecycleEvent) => Date.parse(event.at);

/**
 * The turn opened at `sinceMs` (unknown: the latest one) as the hook tells it. Its start is the first
 * turn_started from then on; its end the latest turn end with the same
 * prompt id after it (a stop hook that blocks makes a second end of the
 * same prompt). Without a matching start, an end after `sinceMs` counts
 * only when it carries no prompt id to compare.
 */
export function turnView(events: readonly CliLifecycleEvent[], sinceMs: number): TurnView {
  const ends = events.filter(isTurnEnd);
  const starts = events.filter((event) => event.kind === 'turn_started');
  const lastEnd = ends.at(-1) ?? null;
  const lastStart = starts.at(-1) ?? null;
  const openNow = !!lastStart && (!lastEnd || ms(lastEnd) < ms(lastStart));
  // A send whose time isn't known: the latest start is the turn going.
  const started = Number.isNaN(sinceMs) ? lastStart : starts.find((event) => ms(event) >= sinceMs - START_SLACK_MS) ?? null;
  let ended: CliLifecycleEvent | null = null;
  if (started) {
    ended = [...ends].reverse().find((event) => ms(event) >= ms(started) && (event.promptId === null || started.promptId === null || event.promptId === started.promptId)) ?? null;
  }
  // A session's start or end alone says nothing of its turns (as before SessionStart was kept).
  return { hooksSeen: events.some(isTurnEvent), started, ended, openNow, lastEnd };
}

/** Removes the files no CLI wrote to in `maxAgeMs`; returns how many. */
export async function pruneLifecycle(dir: string, maxAgeMs: number, now = Date.now()): Promise<number> {
  let removed = 0;
  for (const provider of Object.keys(PARSERS)) {
    const folder = path.join(dir, provider);
    let names: string[];
    try {
      names = await readdir(folder);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!name.endsWith('.jsonl')) continue;
      const file = path.join(folder, name);
      try {
        if (now - (await stat(file)).mtimeMs > maxAgeMs) {
          await unlink(file);
          cache.delete(file);
          removed += 1;
        }
      } catch {
        // Gone already.
      }
    }
  }
  return removed;
}
