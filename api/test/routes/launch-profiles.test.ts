import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/launch-profiles/index.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../src/launch-profiles/index.js')>(),
  getLaunchProfileCatalog: vi.fn(async (refresh = false) => ({
    profiles: [{
      id: 'native:claude', provider: 'claude', label: 'Claude', source: 'native', executable: '/profile-only/claude', args: [],
      home: '/profile-only/home', conversationRoot: '/profile-only/home/projects',
    }],
    discoveredAt: '2026-09-23T00:00:00.000Z', problems: refresh ? [{ source: 'extra', code: 'timeout' }] : [], extraSourcesAvailable: true,
  })),
}));

const { launchProfilesRouter } = await import('../../src/routes/launch-profiles.js');
const profiles = await import('../../src/launch-profiles/index.js');
const app = express().use('/launch-profiles', launchProfilesRouter);

afterEach(() => vi.clearAllMocks());

describe('launch profile catalog route', () => {
  it('returns the cached current catalog', async () => {
    const response = await request(app).get('/launch-profiles');
    expect(response.status).toBe(200);
    expect(response.body.profiles[0].id).toBe('native:claude');
    expect(response.body.profiles[0].quotaAccountId).toBe('native:claude:default');
    expect(JSON.stringify(response.body)).not.toContain('/profile-only');
    expect(profiles.getLaunchProfileCatalog).toHaveBeenCalledWith();
  });

  it('forces a refresh without turning a source failure into an API failure', async () => {
    const response = await request(app).post('/launch-profiles/refresh');
    expect(response.status).toBe(200);
    const { message } = response.body.accountDiscovery.problems[0];
    expect(message).toEqual(expect.any(String));
    expect(response.body.accountDiscovery).toEqual({ complete: false, problems: [{ source: 'extra', code: 'timeout', message }] });
    // Older apps read the same as before.
    expect(response.body.janus).toEqual({ available: false, error: { code: 'timeout', message } });
    expect(profiles.getLaunchProfileCatalog).toHaveBeenCalledWith(true);
  });

  it('reports a complete discovery, in old and new fields, when every source answered', async () => {
    const response = await request(app).get('/launch-profiles');
    expect(response.body.accountDiscovery).toEqual({ complete: true, problems: [] });
    expect(response.body.janus).toEqual({ available: true, error: null });
    expect(response.body.profiles[0]).toMatchObject({ source: 'native', accountId: 'native:claude:default', accountName: 'default' });
  });

  // Every runtime reads its quota now (Agy since 1.5.3's /usage, account-readers/agy.ts).
  it('maps Janus profiles to their own account and Agy to its native Gemini account', async () => {
    vi.mocked(profiles.getLaunchProfileCatalog).mockResolvedValueOnce({
      profiles: [
        { id: 'janus:test', provider: 'codex', label: 'Work', source: 'janus', profileName: 'work', home: '/profile-only', conversationRoot: '/profile-only', executable: '/profile-only/janus' },
        { id: 'native:agy', provider: 'gemini', runtimeId: 'agy', label: 'Agy', source: 'native', executable: 'agy', args: [] },
      ],
      discoveredAt: 'now', problems: [], extraSourcesAvailable: true,
    });
    const response = await request(app).get('/launch-profiles');
    expect(response.body.profiles.map((profile: { quotaAccountId: string | null }) => profile.quotaAccountId)).toEqual(['janus:codex:work', 'native:gemini:default']);
    expect(response.body.profiles.map((profile: { profileName?: string }) => profile.profileName)).toEqual(['work', undefined]);
    expect(response.body.profiles.map((profile: { accountId?: string; accountName?: string }) => [profile.accountId, profile.accountName])).toEqual([['janus:codex:work', 'work'], ['native:gemini:default', 'default']]);
    expect(JSON.stringify(response.body)).not.toContain('/profile-only');
  });
});
