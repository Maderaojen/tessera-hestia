// The host's 遠端控制 as the backend holds it: read from remote-control.json
// once, changed through update (the settings page, `hestia connect`), and
// for a host that has no file yet, the one-time migration (migration.ts),
// written at once so it is decided only once.
//
// The file written by someone else (install.sh's question, a hand edit) is
// read again when it changes, looked at no more than every two seconds and
// only for a request that isn't plainly this computer's (refresh): no
// restart needed.
import { stat } from 'node:fs/promises';
import { migratedOn, migrationReason, type EarlierSetting } from './migration.js';
import { readRemoteControlFile, writeRemoteControlFile, type RemoteControl } from './access.js';

export type RemoteControlStore = {
  /** The setting now. */
  current(): RemoteControl;
  /** Reads the file again if it changed since (at most every two seconds). */
  refresh(): Promise<void>;
  /** Writes the change and holds it from now on. */
  update(next: RemoteControl): Promise<RemoteControl>;
  /** Called after every change, with the new setting. */
  onChange(listener: (control: RemoteControl) => void): () => void;
};

const REFRESH_MS = 2_000;

export async function openRemoteControlStore(deps: {
  file: string;
  /** For a host without the file: what it had before (migration.ts). */
  earlier: () => Promise<EarlierSetting>;
  now?: () => number;
  log?: (message: string) => void;
  warn?: (message: string) => void;
}): Promise<RemoteControlStore> {
  const now = deps.now ?? Date.now;
  const log = deps.log ?? console.log;
  const warn = deps.warn ?? console.warn;
  const listeners = new Set<(control: RemoteControl) => void>();
  const stamp = () => stat(deps.file).then((info) => `${info.mtimeMs}:${info.size}`, () => 'missing');

  let control: RemoteControl;
  const read = await readRemoteControlFile(deps.file, warn);
  if (read === 'missing') {
    const earlier = await deps.earlier();
    control = { on: migratedOn(earlier) };
    try {
      await writeRemoteControlFile(deps.file, control);
      log(`[remote-control] remote_control_migrated: ${control.on ? 'on' : 'off'} (${migrationReason(earlier)}; ${deps.file})`);
    } catch (error) {
      // Held for this run all the same: nobody already using the host is cut off by a full disk.
      warn(`[remote-control] remote_control_unwritable: ${deps.file}: ${(error as Error).message}; ${control.on ? 'on' : 'off'} until restart`);
    }
  } else {
    control = read;
  }

  let seen = await stamp();
  let refreshedAt = now();
  let refreshing: Promise<void> | null = null;

  function set(next: RemoteControl): void {
    const changed = next.on !== control.on;
    control = { ...next };
    if (!changed) return;
    for (const listener of listeners) listener({ ...control });
  }

  async function reread(): Promise<void> {
    const current = await stamp();
    refreshedAt = now();
    if (current === seen) return;
    seen = current;
    const next = await readRemoteControlFile(deps.file, warn);
    if (next === 'missing') return;
    set(next);
  }

  return {
    current: () => ({ ...control }),
    refresh() {
      if (refreshing) return refreshing;
      if (now() - refreshedAt < REFRESH_MS) return Promise.resolve();
      refreshing = reread().finally(() => { refreshing = null; });
      return refreshing;
    },
    async update(next) {
      await writeRemoteControlFile(deps.file, next);
      seen = await stamp();
      set(next);
      return { ...control };
    },
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
