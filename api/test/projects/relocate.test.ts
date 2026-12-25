import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// projects/relocate.ts with the real store, registry and the core's
// relocation and owners (docs/plans/project-roots.md B4, step 3): a
// project's root folder renamed, another folder taken as its root, and
// Claude's conversations (in a temp HOME's ~/.claude/projects) along.

vi.mock('../../src/multiplexer/index.js', () => ({
  openSession: vi.fn(async () => {}),
  closeSession: vi.fn(async () => {}),
  listSessionNames: vi.fn(async () => [] as string[]),
}));

let stateDir: string;
let work: string;
let claudeRoot: string;
let projectStore: typeof import('../../src/project-store/index.js');
let registry: typeof import('../../src/registry/index.js');
let relocate: ReturnType<typeof import('../../src/projects/relocate.js')['createProjectRelocate']>;
let encode: (folder: string) => string;

beforeEach(async () => {
  vi.resetModules();
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'hestia-relocate-state-'));
  work = await realpath(await mkdtemp(path.join(os.tmpdir(), 'hestia-relocate-')));
  process.env.HESTIA_STATE_DIR = stateDir;
  projectStore = await import('../../src/project-store/index.js');
  registry = await import('../../src/registry/index.js');
  ({ claudeProjectDirName: encode } = await import('../../src/runtimes/claude-outside.js'));
  const wiring = await import('../../src/relocation/wiring.js');
  wiring.registerCorePathOwners();
  const { createProjectRelocate } = await import('../../src/projects/relocate.js');
  relocate = createProjectRelocate({ mover: wiring.folderMover, relocation: wiring.relocation, busy: wiring.sessionsBusyWhere });
  claudeRoot = path.join(process.env.HOME!, '.claude', 'projects');
});

afterEach(async () => {
  delete process.env.HESTIA_STATE_DIR;
  await rm(stateDir, { recursive: true, force: true });
  await rm(work, { recursive: true, force: true });
  await rm(path.join(process.env.HOME!, '.claude'), { recursive: true, force: true });
});

const folder = async (...parts: string[]) => {
  const at = path.join(work, ...parts);
  await mkdir(at, { recursive: true });
  return at;
};

/** A session at `cwd` whose tmux ended (or still runs), with one Claude conversation `conversationId`. */
async function session(cwd: string, projectId: string, conversationId: string | null, status: 'dead' | 'idle' = 'dead') {
  const made = await registry.createSession(cwd, projectId);
  const conversations = conversationId ? [{ id: `seg-${conversationId}`, kind: 'cli', provider: 'claude', runtimeId: 'claude-code', providerSessionId: conversationId, startedAt: '2026-12-19T00:00:00.000Z', turns: [], transcript: { state: 'resolved', file: null, identity: null } }] : [];
  await registry.updateSession(made.id, { status, conversations } as never);
  return made.id;
}

/** Claude's folder for `cwd` with these files (name → text). */
async function claudeFolder(cwd: string, files: Record<string, string>) {
  const dir = path.join(claudeRoot, encode(cwd));
  for (const [name, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(dir, name)), { recursive: true });
    await writeFile(path.join(dir, name), text);
  }
  return dir;
}

const exists = (at: string) => stat(at).then(() => true, () => false);

describe('another folder as the root (reroot)', () => {
  it('moves the sessions that were at the old root and only their Claude conversations; memory is copied, the rest stays', async () => {
    const w = await folder('w');
    const app = await folder('w', 'app');
    const project = await projectStore.createProject('輸入法', w);
    const other = await projectStore.createProject('other', null);
    const atRoot = await session(w, project.id, 'c1');
    const inSub = await session(path.join(w, 'other'), project.id, 'c2');
    const notMine = await session(w, other.id, 'c3');
    const oldDir = await claudeFolder(w, {
      'c1.jsonl': '{"cwd":"/w"}\n', 'c1/subagents/a.jsonl': '{}\n', 'c3.jsonl': '{"cwd":"/w"}\n', 'memory/MEMORY.md': '- note\n', 'memory/note.md': 'how we ship\n',
    });

    const { project: after, relocation } = await relocate.rerootProjectTo(project.id, app);

    expect(after.root).toBe(app);
    expect((await registry.getSessionRecord(atRoot))).toMatchObject({ cwd: app, priorCwds: [w] });
    expect((await registry.getSessionRecord(inSub))!.cwd).toBe(path.join(w, 'other'));
    expect((await registry.getSessionRecord(notMine))!.cwd).toBe(w);
    const newDir = path.join(claudeRoot, encode(app));
    expect((await readdir(newDir)).sort()).toEqual(['c1', 'c1.jsonl', 'memory']);
    expect(await exists(path.join(newDir, 'c1', 'subagents', 'a.jsonl'))).toBe(true);
    expect(await readFile(path.join(newDir, 'memory', 'MEMORY.md'), 'utf8')).toBe('- note\n');
    expect((await readdir(oldDir)).sort()).toEqual(['c3.jsonl', 'memory']);
    expect(relocation).toMatchObject({ mode: 'reroot', from: w, to: app, folder: 'linked', complete: true });
    expect(relocation!.owners).toEqual([
      { id: 'projects', status: 'done', count: 1 },
      { id: 'sessions', status: 'done', count: 1 },
      { id: 'conversations:claude-code', status: 'done', count: 1 },
      { id: 'memory:claude-code', status: 'done', count: 1 },
    ]);
  });

  it('refuses the current root, another project\'s root, and waits for a session still running there', async () => {
    const w = await folder('w');
    const app = await folder('w', 'app');
    const lib = await folder('lib');
    const project = await projectStore.createProject('輸入法', w);
    await projectStore.createProject('lib', lib);
    const refusal = (work: Promise<unknown>) => work.then(() => null, (error: { code?: string; outcome?: { status: number; refusal: unknown } }) => error.outcome ?? error.code);
    expect(await refusal(relocate.rerootProjectTo(project.id, w))).toBe('project_root_same');
    expect(await refusal(relocate.rerootProjectTo(project.id, lib))).toBe('project_root_taken');
    const running = await session(w, project.id, 'c1', 'idle');
    expect(await refusal(relocate.rerootProjectTo(project.id, app))).toMatchObject({
      status: 409, refusal: { code: 'folder_move_busy', params: { count: '1' }, busy: [{ sessionId: running, cwd: w }] },
    });
    expect((await projectStore.getProject(project.id))!.root).toBe(w);
  });

  it('keeping the root: not asked about again, nothing moved', async () => {
    const w = await folder('w');
    const project = await projectStore.createProject('w', w);
    expect((await relocate.keepProjectRoot(project.id)).rootKept).toMatchObject({ path: w });
  });
});

describe('the root folder renamed', () => {
  it('renames the folder, the root, its sessions and Claude\'s folder', async () => {
    const app = await folder('輸入法');
    await folder('輸入法', 'src');
    const project = await projectStore.createProject('輸入法', app);
    const id = await session(path.join(app, 'src'), project.id, 'c1');
    await claudeFolder(path.join(app, 'src'), { 'c1.jsonl': `${JSON.stringify({ cwd: path.join(app, 'src') })}\n` });

    const result = await relocate.renameRootFolder(project.id, 'ime');

    const moved = path.join(work, 'ime');
    expect(result).toMatchObject({ mode: 'move', from: app, to: moved, complete: true });
    expect(await exists(path.join(moved, 'src'))).toBe(true);
    expect((await projectStore.getProject(project.id))!.root).toBe(moved);
    expect(await registry.getSessionRecord(id)).toMatchObject({ cwd: path.join(moved, 'src'), priorCwds: [path.join(app, 'src')] });
    expect(await exists(path.join(claudeRoot, encode(path.join(moved, 'src')), 'c1.jsonl'))).toBe(true);
  });

  it('PATCH with a new name and folder name: when the folder can\'t move (a session runs there), the name stays too', async () => {
    const { projectsRouter } = await import('../../src/routes/projects.js');
    const server = express().use(express.json()).use('/projects', projectsRouter);
    const app = await folder('app');
    const project = await projectStore.createProject('app', app);
    const running = await session(app, project.id, null, 'idle');
    const res = await request(server).patch(`/projects/${project.id}`).send({ name: 'renamed', folderName: 'app2' });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'folder_move_busy', busy: [{ sessionId: running, cwd: app }] });
    expect((await projectStore.getProject(project.id))!.name).toBe('app');
    expect(await exists(app)).toBe(true);
    // Once it can: both.
    await registry.updateSession(running, { status: 'dead' });
    const done = await request(server).patch(`/projects/${project.id}`).send({ name: 'renamed', folderName: 'app2' });
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ name: 'renamed', root: path.join(work, 'app2'), relocation: { mode: 'move', complete: true } });
  });
});
