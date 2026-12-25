import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// projects.json moves to version 2 (roots and related folders) once, backed
// up first, and a stop after any step comes right at the next start
// (docs/plans/project-roots.md B1).

let stateDir: string;
const at = (iso: string) => () => new Date(iso);

beforeEach(async () => {
  vi.resetModules();
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'hestia-projects-migration-'));
  process.env.HESTIA_STATE_DIR = stateDir;
});

afterEach(async () => {
  delete process.env.HESTIA_STATE_DIR;
  await rm(stateDir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const V1 = [
  { id: 'two', name: 'two', createdAt: '2026-01-01T00:00:00Z', deletedAt: null, nextSessionNumber: 4, paths: [
    { path: '/w/a', primary: false, addedAt: '2026-01-02T00:00:00Z' },
    { path: '/w/b', primary: true, addedAt: '2026-01-03T00:00:00Z' },
  ] },
  { id: 'none', name: 'none', createdAt: '2026-01-01T00:00:00Z', deletedAt: null, nextSessionNumber: 1, paths: [] },
];
const V1_TEXT = `${JSON.stringify(V1, null, 2)}\n`;
const REGISTRY_TEXT = '{"sessions":"as before"}\n';

async function storeV1(): Promise<void> {
  await mkdir(stateDir, { recursive: true });
  await writeFile(path.join(stateDir, 'projects.json'), V1_TEXT);
  await writeFile(path.join(stateDir, 'registry.json'), REGISTRY_TEXT);
}
const readJson = async (name: string) => JSON.parse(await readFile(path.join(stateDir, name), 'utf-8')) as unknown;
const backups = () => readdir(path.join(stateDir, 'backups')).catch(() => [] as string[]);
const migration = () => import('../../src/project-store/migration.js');

describe('migrateProjectsFile', () => {
  it('the primary path becomes the root, the others related folders; no paths, no root', async () => {
    await storeV1();
    const { migrateProjectsFile } = await migration();

    expect((await migrateProjectsFile()).state).toBe('migrated');

    expect(await readJson('projects.json')).toEqual({ version: 2, projects: [
      { id: 'two', name: 'two', createdAt: '2026-01-01T00:00:00Z', deletedAt: null, nextSessionNumber: 4, root: '/w/b', links: [{ path: '/w/a', addedAt: '2026-01-02T00:00:00Z' }] },
      { id: 'none', name: 'none', createdAt: '2026-01-01T00:00:00Z', deletedAt: null, nextSessionNumber: 1, root: null, links: [] },
    ] });
  });

  it('backs up projects.json and registry.json byte for byte first, and records it', async () => {
    await storeV1();
    const { migrateProjectsFile } = await migration();

    const result = await migrateProjectsFile(at('2026-12-19T08:00:00.000Z'));

    const dir = path.join(stateDir, 'backups', 'projects-v2-2026-12-19T08-00-00-000Z');
    expect(result.backup).toBe(dir);
    expect((await readdir(dir)).sort()).toEqual(['projects.json', 'registry.json']);
    expect(await readFile(path.join(dir, 'projects.json'), 'utf-8')).toBe(V1_TEXT);
    expect(await readFile(path.join(dir, 'registry.json'), 'utf-8')).toBe(REGISTRY_TEXT);
    expect(await readJson('projects-migration.json')).toEqual({ version: 2, at: '2026-12-19T08:00:00.000Z', backup: dir });
  });

  it('rewrites nothing when the backup fails', async () => {
    await storeV1();
    // Backups can't be made: their folder is a file.
    await writeFile(path.join(stateDir, 'backups'), 'not a folder');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { migrateProjectsFile } = await migration();

    expect((await migrateProjectsFile()).state).toBe('legacy');

    expect(await readFile(path.join(stateDir, 'projects.json'), 'utf-8')).toBe(V1_TEXT);
    await expect(readFile(path.join(stateDir, 'projects-migration.json'))).rejects.toThrow();
  });

  it('runs once: the next start backs up and rewrites nothing again', async () => {
    await storeV1();
    const { migrateProjectsFile } = await migration();
    await migrateProjectsFile(at('2026-12-19T08:00:00.000Z'));
    const after = await readFile(path.join(stateDir, 'projects.json'), 'utf-8');

    expect((await migrateProjectsFile(at('2026-12-20T08:00:00.000Z'))).state).toBe('current');

    expect(await backups()).toEqual(['projects-v2-2026-12-19T08-00-00-000Z']);
    expect(await readFile(path.join(stateDir, 'projects.json'), 'utf-8')).toBe(after);
  });

  it('stopped after the backup, before the rewrite: starts over with another backup, the first one kept', async () => {
    await storeV1();
    await mkdir(path.join(stateDir, 'backups', 'projects-v2-2026-12-18T08-00-00-000Z'), { recursive: true });
    const { migrateProjectsFile } = await migration();

    expect((await migrateProjectsFile(at('2026-12-19T08:00:00.000Z'))).state).toBe('migrated');

    expect((await backups()).sort()).toEqual(['projects-v2-2026-12-18T08-00-00-000Z', 'projects-v2-2026-12-19T08-00-00-000Z']);
    expect((await readJson('projects.json') as { version: number }).version).toBe(2);
    expect((await readJson('projects-migration.json') as { backup: string }).backup).toBe(path.join(stateDir, 'backups', 'projects-v2-2026-12-19T08-00-00-000Z'));
  });

  it('stopped after the rewrite, before the record: only the record is written, naming the newest backup', async () => {
    await mkdir(path.join(stateDir, 'backups', 'projects-v2-2026-12-18T08-00-00-000Z'), { recursive: true });
    await mkdir(path.join(stateDir, 'backups', 'projects-v2-2026-12-19T08-00-00-000Z'), { recursive: true });
    await mkdir(path.join(stateDir, 'backups', 'turn-numbers-v1-2026-12-20T08-00-00-000Z'), { recursive: true });
    const v2 = `${JSON.stringify({ version: 2, projects: [] })}\n`;
    await writeFile(path.join(stateDir, 'projects.json'), v2);
    const { migrateProjectsFile } = await migration();

    expect((await migrateProjectsFile(at('2026-12-21T08:00:00.000Z'))).state).toBe('current');

    expect(await readFile(path.join(stateDir, 'projects.json'), 'utf-8')).toBe(v2);
    expect((await backups()).filter((name) => name.startsWith('projects-')).length).toBe(2);
    expect(await readJson('projects-migration.json')).toEqual({ version: 2, at: '2026-12-21T08:00:00.000Z', backup: path.join(stateDir, 'backups', 'projects-v2-2026-12-19T08-00-00-000Z') });
  });

  it('stopped after the rewrite with no backup to be found: the record says none', async () => {
    await mkdir(stateDir, { recursive: true });
    await writeFile(path.join(stateDir, 'projects.json'), JSON.stringify({ version: 2, projects: [] }));
    const { migrateProjectsFile } = await migration();

    await migrateProjectsFile(at('2026-12-21T08:00:00.000Z'));

    expect(await readJson('projects-migration.json')).toEqual({ version: 2, at: '2026-12-21T08:00:00.000Z', backup: null });
  });
});

describe('the project store over the migration', () => {
  const store = () => import('../../src/project-store/index.js');

  it('reads a version 1 file as roots and related folders, migrated on first use', async () => {
    await storeV1();
    const projectStore = await store();

    const listed = await projectStore.listProjects();

    expect(listed.map((p) => [p.id, p.root, p.links.map((link) => link.path)])).toEqual([['two', '/w/b', ['/w/a']], ['none', null, []]]);
    expect((await readJson('projects.json') as { version: number }).version).toBe(2);
  });

  it('leaves a file of a later version as it is and refuses to change projects (projects_file_newer)', async () => {
    await mkdir(stateDir, { recursive: true });
    const v3 = `${JSON.stringify({ version: 3, projects: [{ id: 'future' }] })}\n`;
    await writeFile(path.join(stateDir, 'projects.json'), v3);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const projectStore = await store();

    await expect(projectStore.createProject('new')).rejects.toMatchObject({ code: 'projects_file_newer' });

    expect(await projectStore.listProjects()).toEqual([]);
    expect(await readFile(path.join(stateDir, 'projects.json'), 'utf-8')).toBe(v3);
    expect(errors.mock.calls.some((call) => String(call[0]).includes('projects_file_newer'))).toBe(true);
  });

  it('while the backup fails, keeps writing version 1, so the next start can still back it up first', async () => {
    await storeV1();
    await writeFile(path.join(stateDir, 'backups'), 'not a folder');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const projectStore = await store();

    await projectStore.createProject('new');

    const onDisk = await readJson('projects.json') as { id: string; paths: { path: string; primary: boolean }[] }[];
    expect(Array.isArray(onDisk)).toBe(true);
    expect(onDisk.map((p) => [p.id, p.paths.map((entry) => [entry.path, entry.primary])])).toEqual([
      ['two', [['/w/b', true], ['/w/a', false]]],
      ['none', []],
      [expect.any(String), []],
    ]);
  });
});
