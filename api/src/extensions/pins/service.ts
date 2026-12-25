import type { JsonFileStore } from '@maderaojen/json-file-store';
import { PINS_MAX, type HostPins, type PinKind } from '../../contract/pins.js';
import { oneAtATime } from '../../contract/oneAtATime.js';
import { filePinOfKey, filePinKey, hostPinsOf, keysOf, placed, withKeys, type PinsFile } from './store.js';

// The host's pins, one change at a time (contract/pins.ts): each change
// reads the file the last one left, so two devices pinning at once both
// land. A session's pin outlives the trash (restored, it is pinned again)
// and goes when the session is purged: a read drops those, as the session
// colours do. Files aren't looked at: a file not there now (a disk not
// mounted, a checkout switched) keeps its pin.

export type PinsDeps = {
  store: JsonFileStore<PinsFile>;
  /** Whether a session has a record (in the trash or not). */
  sessionExists(id: string): Promise<boolean>;
};

/** A pin past PINS_MAX. */
export class PinsFull extends Error {
  constructor() { super(`at most ${PINS_MAX} of a kind can be pinned`); }
}
/** A session to pin that the host has no record of. */
export class NoSuchSession extends Error {
  constructor(id: string) { super(`no session ${id}`); }
}

export type PinsService = {
  list(): Promise<HostPins>;
  add(kind: PinKind, key: string, before: string | null): Promise<HostPins>;
  remove(kind: PinKind, key: string): Promise<HostPins>;
  /**
   * A folder moved or renamed (ADR 0102): the pinned files in no project
   * put where `map` says (one already pinned there kept once). A project's
   * files follow the project's own paths. How many change; `write` false
   * only counts.
   */
  relocate(map: (p: string) => string | null, write: boolean): Promise<number>;
};

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((entry, index) => entry === b[index]);

export function createPins(deps: PinsDeps): PinsService {
  const serially = oneAtATime();

  async function edit(kind: PinKind, change: (keys: readonly string[]) => Promise<string[]> | string[]): Promise<PinsFile> {
    const file = await deps.store.load();
    const keys = keysOf(file, kind);
    const next = await change(keys);
    if (same(keys, next)) return file;
    const saved = withKeys(file, kind, next);
    await deps.store.save(saved);
    return saved;
  }

  // The purged sessions' pins dropped (and the file written without them).
  async function pruned(file: PinsFile): Promise<PinsFile> {
    const there = await Promise.all(file.sessions.map((id) => deps.sessionExists(id).catch(() => true)));
    const kept = file.sessions.filter((_, index) => there[index]);
    if (kept.length === file.sessions.length) return file;
    const saved = { ...file, sessions: kept };
    await deps.store.save(saved);
    return saved;
  }

  return {
    list: () => serially(async () => hostPinsOf(await pruned(await deps.store.load()))),
    add: (kind, key, before) => serially(async () => {
      if (kind === 'sessions' && !(await deps.sessionExists(key))) throw new NoSuchSession(key);
      return hostPinsOf(await edit(kind, (keys) => {
        const next = placed(keys, key, before);
        if (next.length > PINS_MAX) throw new PinsFull();
        return next;
      }));
    }),
    remove: (kind, key) => serially(async () => hostPinsOf(await edit(kind, (keys) => keys.filter((entry) => entry !== key)))),
    async relocate(map, write) {
      let count = 0;
      const moved = (keys: readonly string[]) => {
        count = 0;
        const next: string[] = [];
        for (const key of keys) {
          const pin = filePinOfKey(key);
          const to = pin.project ? null : map(pin.path);
          if (to !== null) count += 1;
          const now = to === null ? key : filePinKey({ project: null, path: to });
          if (!next.includes(now)) next.push(now);
        }
        return next;
      };
      if (!write) moved(keysOf(await deps.store.load(), 'files'));
      else await serially(() => edit('files', moved));
      return count;
    },
  };
}
