import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/server.js';
import { issueSessionToken } from '../../src/auth/index.js';
import type { ManagedSession } from '../../src/records/types.js';
import type { Project } from '../../src/project-store/index.js';

vi.mock('../../src/multiplexer/index.js', () => ({
  openSession: vi.fn(async () => {}),
  closeSession: vi.fn(async () => {}),
  listSessionNames: vi.fn(async () => [] as string[]),
  readScreen: vi.fn(async () => ''),
  screenSize: vi.fn(async () => null),
  submitText: vi.fn(async () => {}),
  sendKey: vi.fn(async () => {}),
  runCommandLine: vi.fn(async () => {}),
  CONTROL_KEYS: ['Enter', 'Escape', 'Up', 'Down', 'Left', 'Right', 'Tab'],
}));

vi.mock('../../src/registry/index.js', () => ({
  createSession: vi.fn(),
  getSession: vi.fn(),
  listSessions: vi.fn(),
  listAllSessions: vi.fn(),
  listTrashedSessions: vi.fn(),
  updateSession: vi.fn(),
  removeSession: vi.fn(),
  reconcile: vi.fn(async () => {}),
}));

vi.mock('../../src/project-store/index.js', () => ({
  getProject: vi.fn(),
  listProjects: vi.fn(),
  createProject: vi.fn(),
  renameProject: vi.fn(),
  softDeleteProject: vi.fn(),
  resolveOrCreateProjectByName: vi.fn(),
  setPrimaryProjectPath: vi.fn(),
  addProjectPath: vi.fn(),
  removeProjectPath: vi.fn(),
  addLink: vi.fn(),
  removeLink: vi.fn(),
  keepRoot: vi.fn(),
  INBOX_PROJECT_ID: 'inbox',
}));

const registry = await import('../../src/registry/index.js');
const projectStore = await import('../../src/project-store/index.js');

function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    id: 'proj-1',
    name: 'my-project',
    createdAt: '2026-01-01T00:00:00Z',
    deletedAt: null,
    root: null,
    links: [],
    nextSessionNumber: 1,
    ...overrides,
  };
}

function makeSession(overrides: Partial<ManagedSession> = {}): ManagedSession {
  return {
    id: 'sess-1',
    tmuxName: 'hestia-sess-1',
    cwd: '/some/project',
    projectId: 'proj-1',
    alias: null,
    createdAt: '2026-01-01T00:00:00Z',
    provider: null,
    providerSessionId: null,
    providerSessionFile: null,
    providerLaunchedAt: null,
    status: 'idle',
    lastUserMessageAt: null,
    lastUserMessageText: null,
    deliveryUnconfirmedText: null,
    lastError: null,
    pendingInteraction: null,
    turns: [],
    turnsSourceFile: null,
    ...overrides,
  };
}

let auth: string;

beforeEach(() => {
  auth = `Bearer ${issueSessionToken()}`;
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('GET /api/projects', () => {
  it('only returns active projects (as project-store.listProjects already filters)', async () => {
    vi.mocked(projectStore.listProjects).mockResolvedValueOnce([makeProject({ root: '/w/b' })]);
    const app = createApp();
    const res = await request(app).get('/api/projects').set('Authorization', auth);
    expect(res.status).toBe(200);
    expect(res.body.projects.map((p: { id: string }) => p.id)).toEqual(['proj-1']);
  });

  it('sends the root and related folders, and the paths apps before roots read; never the session counter', async () => {
    const project = makeProject({ root: '/w/b', links: [{ path: '/w/a', addedAt: '2026-01-02T00:00:00Z' }], nextSessionNumber: 7 });
    vi.mocked(projectStore.listProjects).mockResolvedValueOnce([project]);
    const res = await request(createApp()).get('/api/projects').set('Authorization', auth);
    expect(res.body.projects).toEqual([{
      id: 'proj-1', name: 'my-project', createdAt: '2026-01-01T00:00:00Z', deletedAt: null,
      root: '/w/b', links: [{ path: '/w/a', addedAt: '2026-01-02T00:00:00Z' }],
      paths: [{ path: '/w/b', primary: true, addedAt: '2026-01-01T00:00:00Z' }, { path: '/w/a', primary: false, addedAt: '2026-01-02T00:00:00Z' }],
    }]);
  });

  it('a project with no root, or with the root of one made before it, asks for its root to be confirmed', async () => {
    vi.mocked(projectStore.listProjects).mockResolvedValueOnce([
      makeProject({ id: 'first', name: 'first', root: '/w/app' }),
      makeProject({ id: 'later', name: 'later', root: '/w/app', createdAt: '2026-02-01T00:00:00Z' }),
      makeProject({ id: 'none', name: 'none' }),
    ]);
    const res = await request(createApp()).get('/api/projects').set('Authorization', auth);
    expect(res.body.projects.map((p: { id: string; rootCheck?: unknown }) => [p.id, p.rootCheck ?? null])).toEqual([
      ['first', null],
      ['later', { code: 'root_shared', params: { projectId: 'first', name: 'first' } }],
      ['none', { code: 'root_missing' }],
    ]);
  });
});

describe('POST /api/projects', () => {
  it('creates a project', async () => {
    vi.mocked(projectStore.createProject).mockResolvedValueOnce(makeProject());
    const app = createApp();
    const res = await request(app).post('/api/projects').set('Authorization', auth).send({ name: 'my-project' });
    expect(res.status).toBe(201);
    // Only a name (apps before roots): no root yet.
    expect(res.body).toEqual({ id: 'proj-1', name: 'my-project', createdAt: '2026-01-01T00:00:00Z', deletedAt: null, root: null, links: [], rootCheck: { code: 'root_missing' }, paths: [] });
    expect(projectStore.createProject).toHaveBeenCalledWith('my-project');
  });

  it('400s on an empty name', async () => {
    const app = createApp();
    const res = await request(app).post('/api/projects').set('Authorization', auth).send({ name: '' });
    expect(res.status).toBe(400);
    expect(projectStore.createProject).not.toHaveBeenCalled();
  });

  it('400s on a whitespace-only name', async () => {
    const app = createApp();
    const res = await request(app).post('/api/projects').set('Authorization', auth).send({ name: '   ' });
    expect(res.status).toBe(400);
  });

  it('with an existing folder for its root (project_roots); another project\'s root is project_root_taken', async () => {
    const root = os.tmpdir();
    vi.mocked(projectStore.listProjects).mockResolvedValue([]);
    vi.mocked(projectStore.createProject).mockResolvedValueOnce(makeProject({ root }));
    const made = await request(createApp()).post('/api/projects').set('Authorization', auth).send({ name: 'my-project', root: { kind: 'existing', path: root } });
    expect(made.status).toBe(201);
    expect(made.body.root).toBe(root);
    expect(projectStore.createProject).toHaveBeenCalledWith('my-project', path.resolve(root));
    vi.mocked(projectStore.listProjects).mockResolvedValue([makeProject({ id: 'p-hestia', name: 'hestia', root: path.resolve(root) })]);
    const taken = await request(createApp()).post('/api/projects').set('Authorization', auth).send({ name: 'again', root: { kind: 'existing', path: root } });
    expect(taken.status).toBe(409);
    expect(taken.body).toMatchObject({ code: 'project_root_taken', params: { projectId: 'p-hestia', name: 'hestia' } });
    vi.mocked(projectStore.listProjects).mockReset();
  });

  it('400s on a root that isn\'t an absolute path', async () => {
    const res = await request(createApp()).post('/api/projects').set('Authorization', auth).send({ name: 'x', root: { kind: 'existing', path: 'relative' } });
    expect(res.status).toBe(400);
    expect(projectStore.createProject).not.toHaveBeenCalled();
  });
});

describe('POST /api/projects/:id/links', () => {
  it('adds a related folder; the project\'s root is project_link_is_root', async () => {
    const root = path.resolve(os.tmpdir());
    const project = makeProject({ root: '/w/app' });
    vi.mocked(projectStore.getProject).mockResolvedValue(project);
    vi.mocked(projectStore.listProjects).mockResolvedValue([project]);
    vi.mocked(projectStore.addLink).mockResolvedValueOnce({ ...project, links: [{ path: root, addedAt: '2026-01-02T00:00:00Z' }] });
    const added = await request(createApp()).post('/api/projects/proj-1/links').set('Authorization', auth).send({ path: root });
    expect(added.status).toBe(200);
    expect(added.body.links).toEqual([{ path: root, addedAt: '2026-01-02T00:00:00Z' }]);
    vi.mocked(projectStore.getProject).mockResolvedValue({ ...project, root });
    const refused = await request(createApp()).post('/api/projects/proj-1/links').set('Authorization', auth).send({ path: root });
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('project_link_is_root');
    vi.mocked(projectStore.getProject).mockReset();
    vi.mocked(projectStore.listProjects).mockReset();
  });
});

describe('PATCH /api/projects/:id', () => {
  it('renames a project', async () => {
    vi.mocked(projectStore.renameProject).mockResolvedValueOnce(makeProject({ name: 'renamed' }));
    const app = createApp();
    const res = await request(app).patch('/api/projects/proj-1').set('Authorization', auth).send({ name: 'renamed' });
    expect(res.status).toBe(200);
    expect(res.body.name).toBe('renamed');
  });

  it('404s for an unknown id', async () => {
    vi.mocked(projectStore.renameProject).mockResolvedValueOnce(undefined);
    const app = createApp();
    const res = await request(app).patch('/api/projects/nope').set('Authorization', auth).send({ name: 'x' });
    expect(res.status).toBe(404);
  });
});

describe('DELETE /api/projects/:id', () => {
  it('404s when the project does not exist', async () => {
    vi.mocked(projectStore.getProject).mockResolvedValueOnce(undefined);
    const app = createApp();
    const res = await request(app).delete('/api/projects/nope').set('Authorization', auth);
    expect(res.status).toBe(404);
  });

  it('409s when the project still has sessions (including dead ones), and does not delete it', async () => {
    vi.mocked(projectStore.getProject).mockResolvedValueOnce(makeProject());
    vi.mocked(registry.listSessions).mockResolvedValueOnce([makeSession({ status: 'dead' })]);
    const app = createApp();
    const res = await request(app).delete('/api/projects/proj-1').set('Authorization', auth);
    expect(res.status).toBe(409);
    expect(projectStore.softDeleteProject).not.toHaveBeenCalled();
  });

  // The trash isn't a reason to keep a project: only live sessions (what
  // registry.listSessions returns) hold it. Its trashed sessions stay in
  // the registry, unreachable from the app until purged.
  it('counts only live sessions: one whose sessions are all in the trash can be deleted', async () => {
    vi.mocked(projectStore.getProject).mockResolvedValueOnce(makeProject());
    vi.mocked(registry.listSessions).mockResolvedValueOnce([]);
    vi.mocked(registry.listAllSessions).mockResolvedValue([makeSession({ status: 'dead', deletedAt: '2026-10-01T00:00:00Z' })]);
    vi.mocked(projectStore.softDeleteProject).mockResolvedValueOnce(makeProject({ deletedAt: '2026-10-02T00:00:00Z' }));
    const res = await request(createApp()).delete('/api/projects/proj-1').set('Authorization', auth);
    expect(res.status).toBe(204);
    expect(registry.listAllSessions).not.toHaveBeenCalled();
  });

  it('204s and soft-deletes when the project has no sessions', async () => {
    vi.mocked(projectStore.getProject).mockResolvedValueOnce(makeProject());
    vi.mocked(registry.listSessions).mockResolvedValueOnce([makeSession({ projectId: 'other-proj' })]);
    vi.mocked(projectStore.softDeleteProject).mockResolvedValueOnce(makeProject({ deletedAt: '2026-01-02T00:00:00Z' }));
    const app = createApp();
    const res = await request(app).delete('/api/projects/proj-1').set('Authorization', auth);
    expect(res.status).toBe(204);
    expect(projectStore.softDeleteProject).toHaveBeenCalledWith('proj-1');
  });
});

describe('the inbox', () => {
  it('cannot be renamed or deleted', async () => {
    const app = createApp();
    const rename = await request(app).patch('/api/projects/inbox').set('Authorization', auth).send({ name: 'x' });
    const remove = await request(app).delete('/api/projects/inbox').set('Authorization', auth);

    expect(rename.status).toBe(409);
    expect(remove.status).toBe(409);
    expect(projectStore.renameProject).not.toHaveBeenCalled();
    expect(projectStore.softDeleteProject).not.toHaveBeenCalled();
  });
});

describe('project paths', () => {
  it('sets the primary path: the root, sent as a project (no session counter)', async () => {
    const updated = makeProject({ root: '/work/b', links: [{ path: '/work/a', addedAt: '2026-01-02T00:00:00Z' }] });
    vi.mocked(projectStore.setPrimaryProjectPath).mockResolvedValueOnce(updated);
    vi.mocked(projectStore.listProjects).mockResolvedValueOnce([updated]);
    const res = await request(createApp()).post('/api/projects/proj-1/paths/primary').set('Authorization', auth).send({ path: '/work/b' });
    expect(res.status).toBe(200);
    expect(projectStore.setPrimaryProjectPath).toHaveBeenCalledWith('proj-1', '/work/b');
    expect([res.body.root, res.body.paths[0], res.body.nextSessionNumber]).toEqual(['/work/b', { path: '/work/b', primary: true, addedAt: '2026-01-01T00:00:00Z' }, undefined]);
  });

  it('removes a path', async () => {
    vi.mocked(projectStore.removeProjectPath).mockResolvedValueOnce(makeProject());
    const res = await request(createApp()).post('/api/projects/proj-1/paths/remove').set('Authorization', auth).send({ path: '/work/b' });
    expect(res.status).toBe(200);
    expect(projectStore.removeProjectPath).toHaveBeenCalledWith('proj-1', '/work/b');
  });

  it('404s for an unknown project or path, 400s without a path', async () => {
    vi.mocked(projectStore.setPrimaryProjectPath).mockResolvedValueOnce(undefined);
    const app = createApp();
    const unknown = await request(app).post('/api/projects/nope/paths/primary').set('Authorization', auth).send({ path: '/x' });
    const missing = await request(app).post('/api/projects/proj-1/paths/remove').set('Authorization', auth).send({});
    expect(unknown.status).toBe(404);
    expect(missing.status).toBe(400);
  });
});

describe('POST /api/projects/:id/paths', () => {
  it('adds an existing directory', async () => {
    vi.mocked(projectStore.addProjectPath).mockResolvedValueOnce(makeProject());
    const res = await request(createApp()).post('/api/projects/proj-1/paths').set('Authorization', auth).send({ path: os.tmpdir() });
    expect(res.status).toBe(200);
    expect(projectStore.addProjectPath).toHaveBeenCalledWith('proj-1', path.resolve(os.tmpdir()));
  });

  it('400s for a directory that doesn\'t exist, 404s for the inbox', async () => {
    const app = createApp();
    const missing = await request(app).post('/api/projects/proj-1/paths').set('Authorization', auth).send({ path: '/definitely/not/here' });
    const inbox = await request(app).post('/api/projects/inbox/paths').set('Authorization', auth).send({ path: os.tmpdir() });
    expect(missing.status).toBe(400);
    expect(inbox.status).toBe(404);
    expect(projectStore.addProjectPath).not.toHaveBeenCalled();
  });
});
