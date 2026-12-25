import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AssistCatalog } from '../../src/assist/choice.js';
import { assistSettingsStore, createAssist } from '../../src/assist/settings.js';
import { assistRouter } from '../../src/routes/assist.js';

let dir: string;

const catalog: AssistCatalog = {
  async listProfiles() {
    return [{ id: 'native:codex', label: 'Codex', provider: 'codex' } as never];
  },
  async listModels(_profileId, refresh) {
    if (refresh) throw new Error('codex is not logged in');
    return { runtimeId: 'codex-cli', source: 'cli', options: [{ id: 'gpt-6-luna', label: 'Luna', efforts: ['low'] }], fetchedAt: null } as never;
  },
};

function app() {
  const assist = createAssist(assistSettingsStore({ path: path.join(dir, 'assist-settings.json'), legacyPath: path.join(dir, 'none.json') }), catalog);
  return express().use(express.json()).use('/assist', assistRouter(assist));
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'assist-route-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('/assist', () => {
  it('starts with nothing picked, and keeps a choice the account offers', async () => {
    const server = app();
    expect((await request(server).get('/assist/settings')).body).toEqual({ profileId: null, model: null, effort: null });
    const put = await request(server).put('/assist/settings').send({ profileId: 'native:codex', model: 'gpt-6-luna', effort: 'low' });
    expect(put.status).toBe(200);
    expect((await request(server).get('/assist/settings')).body).toEqual({ profileId: 'native:codex', model: 'gpt-6-luna', effort: 'low' });
  });

  it('refuses fields it does not know, and a model the account does not have', async () => {
    const server = app();
    expect((await request(server).put('/assist/settings').send({ enabled: true })).status).toBe(400);
    const put = await request(server).put('/assist/settings').send({ profileId: 'native:codex', model: 'opus' });
    expect(put.status).toBe(400);
    expect(put.body).toMatchObject({ code: 'model_unknown' });
  });

  it('lists the accounts and an account\'s models; a list that fails says why', async () => {
    const server = app();
    expect((await request(server).get('/assist/profiles')).body.profiles.map((profile: { id: string }) => profile.id)).toEqual(['native:codex']);
    expect((await request(server).get('/assist/models?profileId=native:codex')).body.options).toHaveLength(1);
    const failed = await request(server).get('/assist/models?profileId=native:codex&refresh=1');
    expect(failed.status).toBe(502);
    expect(failed.body).toMatchObject({ code: 'model_list_failed' });
  });
});
