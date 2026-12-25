import { writeFileAtomic } from '@maderaojen/json-file-store';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { HOST_FILES_SETTINGS_DEFAULT, type HostFilesSettings } from '../../contract/hostFiles.js';

// 允許查看專案以外的檔案, a host setting:
// host-files.json in the state folder, `{ "v": 1, "outsideProjects": true }`.
// No file is the default (on). A file that can't be read or isn't that
// shape is off, logged as host_files.settings_unreadable: a broken setting
// gives less, never more. Held in memory and read on every request, so a
// change applies to the next one. Saves run one after another, each to
// its own temporary file renamed over the setting's, so two at once
// neither share a temporary file nor land out of order.

export const HOST_FILES_SETTINGS_FILE = 'host-files.json';

export type HostFilesSettingsStore = {
  /** Reads the file (once at start; again on demand). */
  load(): Promise<HostFilesSettings>;
  /** The setting now, once the file has been read. */
  get(): Promise<HostFilesSettings>;
  save(settings: HostFilesSettings): Promise<HostFilesSettings>;
};

function decode(text: string): HostFilesSettings | null {
  try {
    const value = JSON.parse(text) as unknown;
    if (typeof value !== 'object' || value === null) return null;
    const { v, outsideProjects } = value as { v?: unknown; outsideProjects?: unknown };
    return v === 1 && typeof outsideProjects === 'boolean' ? { outsideProjects } : null;
  } catch {
    return null;
  }
}

export function createHostFilesSettingsStore(stateDir: string, log: (line: string) => void = (line) => console.error(line)): HostFilesSettingsStore {
  const file = path.join(stateDir, HOST_FILES_SETTINGS_FILE);
  // Off until read: a request before the first read gives less, never more.
  let settings: HostFilesSettings = { outsideProjects: false };
  let loaded: Promise<HostFilesSettings> | null = null;
  let saving: Promise<unknown> = Promise.resolve();
  async function write(next: HostFilesSettings): Promise<HostFilesSettings> {
    await loaded;
    await mkdir(stateDir, { recursive: true, mode: 0o700 });
    await writeFileAtomic(file, `${JSON.stringify({ v: 1, outsideProjects: next.outsideProjects })}\n`, { mode: 0o600 });
    settings = { outsideProjects: next.outsideProjects };
    return settings;
  }
  async function read(): Promise<HostFilesSettings> {
    let text: string;
    try {
      text = await readFile(file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { ...HOST_FILES_SETTINGS_DEFAULT };
      log(`[host-files] host_files.settings_unreadable code=${(error as NodeJS.ErrnoException).code ?? 'error'}`);
      return { outsideProjects: false };
    }
    const decoded = decode(text);
    if (!decoded) log('[host-files] host_files.settings_unreadable code=invalid');
    return decoded ?? { outsideProjects: false };
  }
  return {
    load() {
      loaded = read().then((value) => { settings = value; return value; });
      return loaded;
    },
    async get() {
      await (loaded ?? this.load());
      return settings;
    },
    save(next) {
      // After the one before, whether it worked or not (`saving` never rejects).
      const done = saving.then(() => write(next));
      saving = done.catch(() => {});
      return done;
    },
  };
}
