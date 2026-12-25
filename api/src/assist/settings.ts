import { access, readFile } from 'node:fs/promises';
import { jsonFileStore } from '@maderaojen/json-file-store';
import { ASSIST_SETTINGS_PATH, RECAP_SETTINGS_PATH } from '../config.js';
import type { AssistModelCatalog, AssistSettings } from '../contract/assist.js';
import type { LaunchOption } from '../contract/meta.js';
import { assistCatalog } from './catalog.js';
import { checkChoice, modelsFor, type AssistCatalog, type AssistResult } from './choice.js';

// The AI-assist account:
// STATE_DIR/assist-settings.json, each state dir its own. It belongs to
// Hestia itself, not to any one helper: the recaps, an add-on module's jobs
// (module-host/ports.ts), naming sessions and ⌘K's AI search all read it.
// It used to be part of the recap settings; the first read of a state dir
// without this file copies the three fields from conversation-recap.json,
// once.

type AssistSettingsFile = AssistSettings & { version: 1 };

export const NO_ASSIST_CHOICE: AssistSettings = { profileId: null, model: null, effort: null };

const stringOrNull = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);

/** The three fields out of whatever is on disk (this file's or the recap settings' shape). */
export function decodeAssistSettings(raw: unknown): AssistSettings {
  if (!raw || typeof raw !== 'object') return { ...NO_ASSIST_CHOICE };
  const r = raw as Record<string, unknown>;
  const profileId = stringOrNull(r.profileId);
  const model = profileId ? stringOrNull(r.model) : null;
  return { profileId, model, effort: model ? stringOrNull(r.effort) : null };
}

const sameChoice = (a: AssistSettings, b: AssistSettings) => a.profileId === b.profileId && a.model === b.model && a.effort === b.effort;

export type AssistChoiceChange = { before: AssistSettings; after: AssistSettings };

export type AssistSettingsStore = {
  load(): Promise<AssistSettings>;
  /** Writes the choice; listeners hear of it when it differs from what was there. */
  save(choice: AssistSettings): Promise<void>;
  onChanged(listener: (change: AssistChoiceChange) => void): () => void;
};

export function assistSettingsStore(options: { path?: string; legacyPath?: string } = {}): AssistSettingsStore {
  const path = options.path ?? ASSIST_SETTINGS_PATH;
  const legacyPath = options.legacyPath ?? RECAP_SETTINGS_PATH;
  const file = jsonFileStore<AssistSettingsFile>({
    path,
    empty: () => ({ version: 1, ...NO_ASSIST_CHOICE }),
    decode: (raw) => ({ version: 1, ...decodeAssistSettings(raw) }),
  });
  const listeners = new Set<(change: AssistChoiceChange) => void>();
  let migrated: Promise<void> | null = null;

  async function migrateOnce(): Promise<void> {
    try {
      await access(path);
      return;
    } catch {
      // No file yet: take the recap settings' choice, if there is one.
    }
    let legacy: AssistSettings = NO_ASSIST_CHOICE;
    try {
      legacy = decodeAssistSettings(JSON.parse(await readFile(legacyPath, 'utf8')));
    } catch {
      // No recap settings either, or unreadable: start with nothing picked.
    }
    file.reset();
    await file.save({ version: 1, ...legacy });
  }

  const load = async (): Promise<AssistSettings> => {
    migrated ??= migrateOnce().catch((error: unknown) => {
      migrated = null;
      throw error;
    });
    await migrated;
    return decodeAssistSettings(await file.load());
  };

  return {
    load,
    async save(choice) {
      const before = await load();
      const after = decodeAssistSettings(choice);
      if (sameChoice(before, after)) return;
      await file.save({ version: 1, ...after });
      for (const listener of listeners) listener({ before, after });
    },
    onChanged(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export type Assist = {
  getSettings(): Promise<AssistSettings>;
  /** The settings with `patch` applied, once the account offers the model and effort. */
  updateSettings(patch: Partial<AssistSettings>): Promise<AssistResult<AssistSettings>>;
  listProfiles(): Promise<LaunchOption[]>;
  listModels(profileId: string, refresh: boolean): Promise<AssistResult<AssistModelCatalog>>;
  onChanged: AssistSettingsStore['onChanged'];
};

export function createAssist(store: AssistSettingsStore, catalog: AssistCatalog): Assist {
  // Read-modify-write, one at a time.
  let queue: Promise<unknown> = Promise.resolve();
  return {
    getSettings: () => store.load(),
    updateSettings(patch) {
      const next = queue.then(async (): Promise<AssistResult<AssistSettings>> => {
        const choice = decodeAssistSettings({ ...(await store.load()), ...patch });
        const refused = await checkChoice(catalog, choice);
        if (refused) return refused;
        await store.save(choice);
        return { ok: true, value: await store.load() };
      });
      queue = next.catch(() => undefined);
      return next;
    },
    listProfiles: () => catalog.listProfiles(),
    listModels: (profileId, refresh) => modelsFor(catalog, profileId, refresh),
    onChanged: (listener) => store.onChanged(listener),
  };
}

/** Hestia's one AI-assist account (the store too: the recap settings read and write it, extensions/recap/wiring.ts). */
export const assistStore: AssistSettingsStore = assistSettingsStore();
export const assist: Assist = createAssist(assistStore, assistCatalog);
