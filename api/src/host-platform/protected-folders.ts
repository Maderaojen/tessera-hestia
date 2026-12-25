import { opendir } from 'node:fs/promises';
import path from 'node:path';
import { HOME } from '../config.js';
import { hostPlatform } from './index.js';

// Reading inside a folder the system guards (macOS: Documents, Desktop…)
// waits until someone at the machine answers the system's question, and
// nothing can cancel that read. Node has only four threads for file work,
// so four such reads stop every other file read in the backend
// (host-platform-caveats: macos.tcc.prompt-blocks). This lets one read wait
// at a time: while it does, any other read in a guarded folder fails at
// once, and the caller stops waiting after a few seconds either way.

/** A read in `folder` is waiting for the system's question to be answered. */
export class PermissionPending extends Error {
  constructor(public readonly folder: string) {
    super(`waiting for permission to read ${folder}`);
  }
}

export type ProtectedFolders = {
  /** The guarded folder `target` is or is inside of, or null. */
  folderOf(target: string): string | null;
  /** Runs `read` of `target`, guarded as above when `target` is in a guarded folder. */
  read<T>(target: string, read: () => Promise<T>): Promise<T>;
  /**
   * Before reading anything inside `target`: lists the guarded folder it
   * is in, which is what the system asks about, so the question is
   * answered (or still pending: PermissionPending) before a read that
   * can't be stopped. Nothing to do outside guarded folders or once
   * answered. A stat (a realpath) doesn't always ask; a listing does.
   */
  ensure(target: string): Promise<void>;
};

export function createProtectedFolders(folders: readonly string[], options: { timeoutMs?: number } = {}): ProtectedFolders {
  const timeoutMs = options.timeoutMs ?? 3000;
  // Compared without case: macOS's file systems usually ignore it.
  const guarded = folders.map((folder) => ({ folder, key: path.resolve(folder).toLowerCase() }));
  // Folders a read has finished in, either way: the system has its answer
  // and won't ask again (macos.tcc.denied-stays), so reads there run freely.
  const answered = new Set<string>();
  let waiting: string | null = null;

  function folderOf(target: string): string | null {
    const key = path.resolve(target).toLowerCase();
    return guarded.find((entry) => key === entry.key || key.startsWith(entry.key + path.sep))?.folder ?? null;
  }

  const guard: ProtectedFolders = {
    folderOf,
    async ensure(target) {
      const folder = folderOf(target);
      if (!folder || answered.has(folder)) return;
      await guard.read(folder, async () => { await (await opendir(folder)).close(); });
    },
    async read(target, read) {
      const folder = folderOf(target);
      if (!folder || answered.has(folder)) return read();
      if (waiting) throw new PermissionPending(waiting);
      waiting = folder;
      const attempt = read();
      // The slot stays taken until the read itself ends, not the wait for it.
      void attempt.then(() => undefined, () => undefined).then(() => {
        answered.add(folder);
        waiting = null;
      });
      let timer: NodeJS.Timeout | undefined;
      const gaveUp = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new PermissionPending(folder)), timeoutMs);
        timer.unref();
      });
      try {
        return await Promise.race([attempt, gaveUp]);
      } finally {
        clearTimeout(timer);
      }
    },
  };
  return guard;
}

let current: ProtectedFolders | null = null;

/** This machine's guarded folders, as its platform names them. */
export function protectedFolders(): ProtectedFolders {
  return current ??= createProtectedFolders(hostPlatform().privacy.protectedFolders(HOME));
}

/** Tests: pin an instance, or null to go back to this machine's. */
export function useProtectedFolders(folders: ProtectedFolders | null): void {
  current = folders;
}
