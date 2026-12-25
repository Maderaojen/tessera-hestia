import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AssistCatalog } from '../../src/assist/choice.js';
import { assistSettingsStore, createAssist } from '../../src/assist/settings.js';

// The AI-assist account.

let dir: string;
let file: string;
let legacy: string;

const catalog: AssistCatalog = {
  async listProfiles() {
    return [{ id: 'native:codex', label: 'Codex', provider: 'codex' } as never, { id: 'native:claude', label: 'Claude', provider: 'claude' } as never];
  },
  async listModels(profileId) {
    if (profileId === 'native:claude') return { runtimeId: 'claude-code', source: 'static', options: [{ id: 'haiku', label: 'Haiku', efforts: [] }], fetchedAt: null } as never;
    return { runtimeId: 'codex-cli', source: 'cli', options: [{ id: 'gpt-6-luna', label: 'Luna', efforts: ['low', 'medium'] }], fetchedAt: null } as never;
  },
};

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'assist-settings-'));
  file = path.join(dir, 'assist-settings.json');
  legacy = path.join(dir, 'conversation-recap.json');
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('the one-time move from the recap settings', () => {
  it('a state dir with recap settings and no assist file takes their account, model and effort', async () => {
    await writeFile(legacy, JSON.stringify({ version: 1, enabled: true, profileId: 'native:codex', model: 'gpt-6-luna', effort: 'low' }));
    const store = assistSettingsStore({ path: file, legacyPath: legacy });
    expect(await store.load()).toEqual({ profileId: 'native:codex', model: 'gpt-6-luna', effort: 'low' });
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ version: 1, profileId: 'native:codex', model: 'gpt-6-luna', effort: 'low' });
  });

  it('once the assist file is there, the recap settings are no longer read', async () => {
    await writeFile(file, JSON.stringify({ version: 1, profileId: 'native:claude', model: 'haiku', effort: null }));
    await writeFile(legacy, JSON.stringify({ profileId: 'native:codex', model: 'gpt-6-luna' }));
    expect(await assistSettingsStore({ path: file, legacyPath: legacy }).load()).toEqual({ profileId: 'native:claude', model: 'haiku', effort: null });
  });

  it('nothing to move from (or unreadable) is nothing picked', async () => {
    await writeFile(legacy, '{ not json');
    expect(await assistSettingsStore({ path: file, legacyPath: legacy }).load()).toEqual({ profileId: null, model: null, effort: null });
  });
});

describe('changing the account', () => {
  it('a model the account has is kept, and listeners hear of the change once', async () => {
    const store = assistSettingsStore({ path: file, legacyPath: legacy });
    const heard: unknown[] = [];
    store.onChanged((change) => heard.push(change));
    const assist = createAssist(store, catalog);
    expect(await assist.updateSettings({ profileId: 'native:codex', model: 'gpt-6-luna', effort: 'medium' })).toEqual({ ok: true, value: { profileId: 'native:codex', model: 'gpt-6-luna', effort: 'medium' } });
    await assist.updateSettings({ effort: 'medium' });
    expect(heard).toEqual([{ before: { profileId: null, model: null, effort: null }, after: { profileId: 'native:codex', model: 'gpt-6-luna', effort: 'medium' } }]);
  });

  it('a model the account does not have, or an effort the model does not have, is refused and nothing changes', async () => {
    const assist = createAssist(assistSettingsStore({ path: file, legacyPath: legacy }), catalog);
    expect(await assist.updateSettings({ profileId: 'native:claude', model: 'gpt-6-luna' })).toMatchObject({ ok: false, status: 400, code: 'model_unknown' });
    expect(await assist.updateSettings({ profileId: 'native:codex', model: 'gpt-6-luna', effort: 'max' })).toMatchObject({ ok: false, code: 'invalid_request' });
    expect(await assist.updateSettings({ profileId: 'janus:gone' })).toMatchObject({ ok: false, code: 'launch_profile_unavailable' });
    expect(await assist.getSettings()).toEqual({ profileId: null, model: null, effort: null });
  });
});
