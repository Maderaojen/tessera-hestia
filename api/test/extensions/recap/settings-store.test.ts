import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RECAP_SETTINGS_PATH, STATE_DIR } from '../../../src/config.js';
import { assistSettingsStore } from '../../../src/assist/settings.js';
import { applyRecapSettingsPatch, decodeRecapSettings, emptyRecapSettings, recapRunnerDir, recapSettingsPath, recapSettingsStore, recapSettingsWithAssist, type RecapSettingsState } from '../../../src/extensions/recap/settings-store.js';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'recap-settings-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const NOW = '2026-10-05T02:00:00.000Z';

describe('the recap settings file', () => {
  it('lives in the state dir, with the runner\'s folder beside it', () => {
    expect(recapSettingsPath(STATE_DIR)).toBe(path.join(STATE_DIR, 'conversation-recap.json'));
    expect(recapRunnerDir(STATE_DIR)).toBe(path.join(STATE_DIR, 'recap-runner'));
    // The file the AI-assist settings copied their account from once is this one.
    expect(RECAP_SETTINGS_PATH).toBe(recapSettingsPath(STATE_DIR));
  });

  it('starts off, with nothing chosen', async () => {
    expect(await recapSettingsStore(path.join(dir, 'r.json')).load()).toEqual({
      version: 1, enabled: false, profileId: null, model: null, effort: null, backfillOld: false, enabledAt: null, pause: null,
    });
  });

  it('is saved and read back', async () => {
    const file = path.join(dir, 'r.json');
    const state: RecapSettingsState = {
      ...emptyRecapSettings(), enabled: true, profileId: 'native:codex', model: 'gpt-6-luna', effort: 'low', enabledAt: NOW,
      pause: { code: 'account_limited', until: '2026-10-05T05:00:00.000Z', at: NOW },
    };
    await recapSettingsStore(file).save(state);
    expect(await recapSettingsStore(file).load()).toEqual(state);
    expect(JSON.parse(await readFile(file, 'utf-8'))).toEqual(state);
  });

  it.each([
    ['not an object', 'x'],
    ['fields of the wrong type', { enabled: 'yes', profileId: 3, backfillOld: 1 }],
    ['an unknown pause', { enabled: true, pause: { code: 'tired', at: NOW } }],
  ])('falls back to the defaults for %s', (_name, raw) => {
    const decoded = decodeRecapSettings(raw);
    expect(decoded.pause).toBeNull();
    expect(decoded.profileId).toBeNull();
    expect(decoded.backfillOld).toBe(false);
  });

  it('a file that isn\'t JSON fails the load instead of passing for the defaults', async () => {
    const file = path.join(dir, 'r.json');
    await writeFile(file, '{');
    await expect(recapSettingsStore(file).load()).rejects.toThrow();
  });
});

describe('applyRecapSettingsPatch', () => {
  const on: RecapSettingsState = { ...emptyRecapSettings(), enabled: true, profileId: 'native:codex', model: 'gpt-6-luna', effort: 'low', enabledAt: '2026-10-01T00:00:00.000Z' };

  it('stamps enabledAt each time the recaps are turned on, and only then', () => {
    expect(applyRecapSettingsPatch(emptyRecapSettings(), { enabled: true, profileId: 'p', model: 'm' }, NOW).enabledAt).toBe(NOW);
    expect(applyRecapSettingsPatch(on, { enabled: true, backfillOld: true }, NOW).enabledAt).toBe(on.enabledAt);
    const off = applyRecapSettingsPatch(on, { enabled: false }, NOW);
    expect(off.enabledAt).toBe(on.enabledAt);
    expect(applyRecapSettingsPatch(off, { enabled: true }, '2026-10-06T00:00:00.000Z').enabledAt).toBe('2026-10-06T00:00:00.000Z');
  });

  it.each([
    ['another account lifts a gone account', 'profile_unavailable', { profileId: 'janus:x' }, null],
    ['another model lifts a refused model', 'model_rejected', { model: 'gpt-6-sol' }, null],
    ['another account lifts an account over its limit', 'account_limited', { profileId: 'janus:x' }, null],
    ['another model keeps an account over its limit', 'account_limited', { model: 'gpt-6-sol' }, 'account_limited'],
    ['another effort lifts nothing', 'model_rejected', { effort: 'high' }, 'model_rejected'],
    ['the same account again lifts nothing', 'profile_unavailable', { profileId: 'native:codex' }, 'profile_unavailable'],
  ] as const)('%s', (_name, code, patch, expected) => {
    const paused: RecapSettingsState = { ...on, pause: { code, until: null, at: NOW } };
    expect(applyRecapSettingsPatch(paused, patch, NOW).pause?.code ?? null).toBe(expected);
  });
});

// The account, model and effort are the AI-assist ones (ADR 0066 §1): the
// recap settings read and write them there.
describe('the recap settings on top of the assist settings', () => {
  it('read the account from the assist settings, and write a change of it there', async () => {
    const file = path.join(dir, 'assist-settings.json');
    const legacy = path.join(dir, 'conversation-recap.json');
    await recapSettingsStore(legacy).save({ ...emptyRecapSettings(), enabled: true, profileId: 'native:codex', model: 'gpt-6-luna', effort: 'low' });
    const account = assistSettingsStore({ path: file, legacyPath: legacy });
    const recapStore = recapSettingsWithAssist(recapSettingsStore(legacy), account);
    await account.save({ profileId: 'native:claude', model: 'haiku', effort: null });
    expect(await recapStore.load()).toMatchObject({ enabled: true, profileId: 'native:claude', model: 'haiku', effort: null });
    await recapStore.save({ ...(await recapStore.load()), profileId: 'native:codex', model: 'gpt-6-luna', effort: 'low' });
    expect(await account.load()).toEqual({ profileId: 'native:codex', model: 'gpt-6-luna', effort: 'low' });
  });
});
