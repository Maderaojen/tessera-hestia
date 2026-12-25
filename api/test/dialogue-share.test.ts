import { describe, expect, it } from 'vitest';
import { describeShared } from '../src/dialogue/share.js';

// What a paired host's copy is told about this host's projects. Which paths a copy will write is
// host-peers' (test/extensions/host-peers/pull.test.ts).

describe('describeShared', () => {
  it('gives each project its root and its remote without user or password, deleted ones marked', async () => {
    const remotes: Record<string, string> = { '/work/app': 'https://user:token@example.com/Org/app.git' };
    const shared = await describeShared({
      projects: async () => [
        { id: 'p1', name: 'app', root: '/work/app', deletedAt: null },
        { id: 'p2', name: 'old', root: null, deletedAt: '2026-10-01T00:00:00Z' },
      ],
      sessions: async () => [{ tmuxName: 'hestia-1', projectId: 'p1', cwd: '/work/app' }, { tmuxName: 'hestia-2', projectId: null, cwd: '/tmp/x' }],
      remoteOf: async (folder) => remotes[folder] ?? null,
    });
    expect(shared.projects).toEqual([
      { id: 'p1', name: 'app', path: '/work/app', remote: 'example.com/Org/app' },
      { id: 'p2', name: 'old', path: null, remote: null, deletedAt: '2026-10-01T00:00:00Z' },
    ]);
    expect(shared.folders).toEqual({ 'hestia-1': { projectId: 'p1', cwd: '/work/app' }, 'hestia-2': { cwd: '/tmp/x' } });
  });
});
