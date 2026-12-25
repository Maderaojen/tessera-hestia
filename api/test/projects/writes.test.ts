import { mkdir, mkdtemp, realpath, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// projects/writes.ts and projects/dto.ts against the real store (a temp
// state folder) and real folders (a temp work folder): what the host
// checks before a project's root or related folder is written.

let stateDir: string;
let work: string;
let projectStore: typeof import('../../src/project-store/index.js');
let writes: typeof import('../../src/projects/writes.js');
let dto: typeof import('../../src/projects/dto.js');

beforeEach(async () => {
  vi.resetModules();
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'hestia-project-writes-state-'));
  work = await realpath(await mkdtemp(path.join(os.tmpdir(), 'hestia-project-writes-')));
  process.env.HESTIA_STATE_DIR = stateDir;
  projectStore = await import('../../src/project-store/index.js');
  writes = await import('../../src/projects/writes.js');
  dto = await import('../../src/projects/dto.js');
});

afterEach(async () => {
  vi.doUnmock('../../src/git/init.js');
  delete process.env.HESTIA_STATE_DIR;
  await rm(stateDir, { recursive: true, force: true });
  await rm(work, { recursive: true, force: true });
});

const refusal = (work: Promise<unknown>) => work.then(() => null, (error: unknown) => {
  const { status, code, params } = error as { status: number; code: string; params?: unknown };
  return { status, code, ...(params ? { params } : {}) };
});

const folder = async (...parts: string[]) => {
  const at = path.join(work, ...parts);
  await mkdir(at, { recursive: true });
  return at;
};

describe('a new project\'s root', () => {
  it('an existing folder becomes its root; another project\'s root is refused, whatever the app showed', async () => {
    const app = await folder('app');
    const { project } = await writes.createProjectWithRoot('hestia', { kind: 'existing', path: app });
    expect(project.root).toBe(app);
    expect(await refusal(writes.createProjectWithRoot('again', { kind: 'existing', path: `${app}/` }))).toEqual({
      status: 409, code: 'project_root_taken', params: { projectId: project.id, name: 'hestia' },
    });
    expect((await projectStore.listProjects()).map((p) => p.name)).toEqual(['hestia']);
  });

  it('a folder that isn\'t there: folder_not_found, no project', async () => {
    expect(await refusal(writes.createProjectWithRoot('x', { kind: 'existing', path: path.join(work, 'gone') }))).toMatchObject({ status: 400, code: 'folder_not_found' });
    expect(await projectStore.listProjects()).toEqual([]);
  });

  it('a new folder is made in its parent, with a git repository when asked', async () => {
    const { project, created } = await writes.createProjectWithRoot('輸入法', { kind: 'new', parent: work, folder: '輸入法', git: true });
    const made = path.join(work, '輸入法');
    expect(created).toEqual({ path: made, git: 'initialized' });
    expect(project.root).toBe(made);
    expect((await stat(path.join(made, '.git', 'HEAD'))).isFile()).toBe(true);
    const plain = await writes.createProjectWithRoot('notes', { kind: 'new', parent: work, folder: 'notes', git: false });
    expect(plain.created).toEqual({ path: path.join(work, 'notes'), git: 'skipped' });
  });

  it('a name already in the parent: path_exists, and no project is made', async () => {
    await folder('taken');
    expect(await refusal(writes.createProjectWithRoot('taken', { kind: 'new', parent: work, folder: 'taken', git: true }))).toMatchObject({ status: 409, code: 'path_exists' });
    expect(await projectStore.listProjects()).toEqual([]);
  });

  it('git init failing leaves the folder and the project made, and says so', async () => {
    vi.resetModules();
    vi.doMock('../../src/git/init.js', () => ({ initRepo: async () => { throw Object.assign(new Error('no git'), { kind: 'unavailable' }); } }));
    const fresh = await import('../../src/projects/writes.js');
    const { project, created } = await fresh.createProjectWithRoot('app', { kind: 'new', parent: work, folder: 'app', git: true });
    expect(created).toEqual({ path: path.join(work, 'app'), git: 'failed' });
    expect(project.root).toBe(path.join(work, 'app'));
  });
});

describe('related folders', () => {
  it('added and taken out; the root and one already there are refused; another project\'s root is allowed', async () => {
    const app = await folder('app');
    const lib = await folder('lib');
    const other = await folder('other');
    const { project } = await writes.createProjectWithRoot('app', { kind: 'existing', path: app });
    await writes.createProjectWithRoot('other', { kind: 'existing', path: other });
    expect((await writes.addProjectLink(project.id, lib)).links.map((link) => link.path)).toEqual([lib]);
    expect(await refusal(writes.addProjectLink(project.id, app))).toEqual({ status: 409, code: 'project_link_is_root' });
    expect(await refusal(writes.addProjectLink(project.id, lib))).toEqual({ status: 409, code: 'project_link_exists' });
    expect((await writes.addProjectLink(project.id, other)).links.map((link) => link.path)).toEqual([lib, other]);
    expect((await writes.removeProjectLink(project.id, lib)).links.map((link) => link.path)).toEqual([other]);
    expect(await refusal(writes.removeProjectLink(project.id, app))).toEqual({ status: 409, code: 'project_link_is_root' });
  });

  it('taken out and added again (復原): a related folder again, with a new addedAt', async () => {
    const app = await folder('app');
    const lib = await folder('lib');
    const { project } = await writes.createProjectWithRoot('app', { kind: 'existing', path: app });
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-12-19T10:00:00.000Z'));
      expect((await writes.addProjectLink(project.id, lib)).links).toEqual([{ path: lib, addedAt: '2026-12-19T10:00:00.000Z' }]);
      await writes.removeProjectLink(project.id, lib);
      vi.setSystemTime(new Date('2026-12-19T10:00:04.000Z'));
      expect((await writes.addProjectLink(project.id, lib)).links).toEqual([{ path: lib, addedAt: '2026-12-19T10:00:04.000Z' }]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('the inbox keeps no folders', async () => {
    expect(await refusal(writes.addProjectLink('inbox', await folder('x')))).toEqual({ status: 404, code: 'not_found' });
  });
});

describe('rootCheck', () => {
  it('a root holding two git repos asks to be confirmed, until the user keeps it', async () => {
    const w = await folder('w');
    await folder('w', 'a', '.git');
    await folder('w', 'b', '.git');
    const { project } = await writes.createProjectWithRoot('w', { kind: 'existing', path: w });
    const [sent] = await dto.projectDtos(await projectStore.listProjects());
    expect(sent!.rootCheck).toEqual({ code: 'contains_repos', params: { count: 2 } });
    await projectStore.keepRoot(project.id);
    const [kept] = await dto.projectDtos(await projectStore.listProjects());
    expect(kept!.rootCheck).toBeUndefined();
  });
});
