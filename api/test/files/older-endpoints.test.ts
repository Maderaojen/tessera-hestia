import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as auth from '../../src/auth/index.js';
import { useDeniedPathsInput } from '../../src/denied-paths/index.js';
import { linuxPrivateData } from '../../src/host-platform/index.js';
import type { Project } from '../../src/project-store/index.js';
import { createApp } from '../../src/server.js';
import type { ManagedSession } from '../../src/records/types.js';

// docs/specs/host-file-reads.md 「合併前必須有的測試」, last row: the older
// endpoints (repo/file, sessions/:id/files) use the same, wider denied
// list. The project is the (temporary) home folder itself, holding
// symlinks to ~/.aws and ~/.config/gcloud — inside the project, so the
// fence's "leads out" doesn't stop them; ~/.config/gcloud isn't a
// likely-secret name either, so only the list does.

vi.mock('../../src/registry/index.js', () => ({
  getSession: vi.fn(),
  getSessionRecord: vi.fn(),
  listSessions: vi.fn(async () => []),
  reconcile: vi.fn(async () => {}),
}));
const registry = await import('../../src/registry/index.js');

const store = vi.hoisted(() => ({ project: null as Project | null }));
vi.mock('../../src/project-store/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/project-store/index.js')>();
  return { ...actual, getProject: vi.fn(async (id: string) => (store.project?.id === id ? store.project : undefined)) };
});
vi.mock('../../src/spawn/roots.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/spawn/roots.js')>();
  return { ...actual, spawnRoots: vi.fn(async () => []), spawned: vi.fn(async () => []) };
});

let base: string;
let home: string;
let project: string;
let login: string;

function write(file: string, content: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
}

beforeAll(() => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'hestia-host-files-older-')));
  home = path.join(base, 'home');
  project = home;
  write(path.join(home, '.aws/credentials'), '[default]');
  write(path.join(home, '.config/gcloud/application_default_credentials.json'), '{}');
  write(path.join(project, 'README.md'), '# r\n');
  symlinkSync(path.join(home, '.aws'), path.join(project, 'aws'));
  symlinkSync(path.join(home, '.config/gcloud'), path.join(project, 'cloud'));
});

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

beforeEach(() => {
  useDeniedPathsInput({ home, accountHomes: [], privateData: linuxPrivateData(home) });
  login = `Bearer ${auth.issueSessionToken()}`;
  store.project = { id: 'p1', name: 'proj', createdAt: '2026-11-01T00:00:00.000Z', deletedAt: null, root: project, links: [], nextSessionNumber: 1 };
  vi.mocked(registry.getSession).mockImplementation(async (id: string) => (id === 's1' ? ({ id: 's1', cwd: project, projectId: 'p1', status: 'ready' } as unknown as ManagedSession) : undefined));
});

afterEach(() => {
  useDeniedPathsInput(null);
  vi.clearAllMocks();
});

const get = (url: string) => request(createApp()).get(url).set('Authorization', login);
const q = (params: Record<string, string>) => new URLSearchParams(params).toString();

describe('the older endpoints use the wider list', () => {
  it('a plain file in the project still reads', async () => {
    expect((await get(`/api/projects/p1/repo/file?${q({ root: project, path: 'README.md' })}`)).status).toBe(200);
    expect((await get(`/api/sessions/s1/files?${q({ path: 'README.md' })}`)).status).toBe(200);
  });

  it('repo/file and sessions/:id/files refuse a symlink into ~/.aws or ~/.config/gcloud', async () => {
    for (const relative of ['aws/credentials', 'cloud/application_default_credentials.json', '.config/gcloud/application_default_credentials.json', '.CONFIG/gcloud/application_default_credentials.json']) {
      const repo = await get(`/api/projects/p1/repo/file?${q({ root: project, path: relative })}`);
      expect([relative, repo.status]).toEqual([relative, 403]);
      expect(['path_forbidden', 'path_sensitive']).toContain(repo.body.code);
      const session = await get(`/api/sessions/s1/files?${q({ path: relative })}`);
      expect([relative, session.status]).toEqual([relative, 403]);
    }
    // ~/.config/gcloud isn't a likely-secret name: only the list stops it.
    expect((await get(`/api/projects/p1/repo/file?${q({ root: project, path: 'cloud/application_default_credentials.json' })}`)).body.code).toBe('path_forbidden');
  });
});
