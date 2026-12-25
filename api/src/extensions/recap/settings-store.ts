import { isRecapPauseCode, type ConversationRecapPause, type ConversationRecapSettings } from '../../contract/recap.js';
import path from 'node:path';
import { jsonFileStore, type JsonFileStore } from '@maderaojen/json-file-store';
import type { ModuleHost } from '../../module-host/types.js';

// The recap settings and the global pause (STATE_DIR/conversation-recap.json). Each state dir has its own, so a
// dev and a stable backend never share them, and a backend that never
// turned recaps on never runs one. The queue itself isn't kept: it is
// rebuilt from the conversations and their recaps on start.

export type RecapSettingsState = ConversationRecapSettings & {
  version: 1;
  // When the recaps were last turned on.
  enabledAt: string | null;
  pause: ConversationRecapPause;
};

export function emptyRecapSettings(): RecapSettingsState {
  return { version: 1, enabled: false, profileId: null, model: null, effort: null, backfillOld: false, enabledAt: null, pause: null };
}

const stringOrNull = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);

/** Whatever is on disk, made the current shape; anything unreadable falls back to the defaults. */
export function decodeRecapSettings(raw: unknown): RecapSettingsState {
  const state = emptyRecapSettings();
  if (!raw || typeof raw !== 'object') return state;
  const r = raw as Record<string, unknown>;
  const pause = r.pause as Record<string, unknown> | null | undefined;
  return {
    ...state,
    enabled: r.enabled === true,
    profileId: stringOrNull(r.profileId),
    model: stringOrNull(r.model),
    effort: stringOrNull(r.effort),
    backfillOld: r.backfillOld === true,
    enabledAt: stringOrNull(r.enabledAt),
    pause: pause && typeof pause === 'object' && isRecapPauseCode(pause.code) && typeof pause.at === 'string'
      ? { code: pause.code, until: stringOrNull(pause.until), at: pause.at }
      : null,
  };
}

/**
 * The recap settings' file in Hestia's state folder. The AI-assist settings
 * copied their account from it once (config.ts RECAP_SETTINGS_PATH, the
 * same file; a test holds the two to it).
 */
export function recapSettingsPath(stateDir: string): string {
  return path.join(stateDir, 'conversation-recap.json');
}

/** The empty folder every recap CLI runs in (no project's). */
export function recapRunnerDir(stateDir: string): string {
  return path.join(stateDir, 'recap-runner');
}

export function recapSettingsStore(file: string): JsonFileStore<RecapSettingsState> {
  return jsonFileStore({ path: file, empty: emptyRecapSettings, decode: decodeRecapSettings });
}

type AccountChoice = Pick<ConversationRecapSettings, 'profileId' | 'model'>;

/**
 * Whether picking `after` instead of `before` lifts `pause`: another account
 * lifts any pause (a gone account, a refused model, an account over its
 * limit); another model lifts one unless the account is over its limit,
 * which no model gets around. Nothing ever picks another account by itself.
 */
export function choiceLiftsPause(pause: ConversationRecapPause, before: AccountChoice, after: AccountChoice): boolean {
  if (!pause) return false;
  return before.profileId !== after.profileId || (before.model !== after.model && pause.code !== 'account_limited');
}

/**
 * The settings with `patch` applied (already validated). Turning recaps on
 * stamps enabledAt; picking another account or model may lift the pause
 * (choiceLiftsPause).
 */
export function applyRecapSettingsPatch(state: RecapSettingsState, patch: Partial<ConversationRecapSettings>, now: string): RecapSettingsState {
  const next: RecapSettingsState = { ...state, ...patch };
  if (next.enabled && !state.enabled) next.enabledAt = now;
  if (choiceLiftsPause(state.pause, state, next)) next.pause = null;
  return next;
}

/**
 * The recap settings as the scheduler reads and writes them, with the
 * account, model and effort kept in the AI-assist settings: read
 * from there, and written there when the recap settings change them. The
 * recap file keeps its own fields (on, backfill, pause); the copy of the
 * three it still holds is only for an older backend.
 */
export function recapSettingsWithAssist(own: JsonFileStore<RecapSettingsState>, account: Pick<NonNullable<ModuleHost['assist']>, 'load' | 'save'>): JsonFileStore<RecapSettingsState> {
  return {
    async load() {
      const [state, choice] = await Promise.all([own.load(), account.load()]);
      return { ...state, ...choice };
    },
    async save(value) {
      await account.save({ profileId: value.profileId, model: value.model, effort: value.effort });
      await own.save(value);
    },
    queued: () => own.queued(),
    reset: () => own.reset(),
  };
}
