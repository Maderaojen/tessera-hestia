import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ManagedSession } from '../../src/records/types.js';

// Which of a conversation's changed files are named, and under which root
// (process/session-touched.ts). The route over real repos is
// test/routes/repo-files.test.ts; git's answer and the transcripts' are
// stood in for here, the folders are real.

const store = vi.hoisted(() => ({
  roots: [] as string[],
  spawned: [] as unknown[],
  edits: { supported: true, missing: false, edits: [] as { file: string; at: string | null }[] },
  changed: [] as string[],
}));
vi.mock('../../src/files/project-roots.js', () => ({ projectRoots: async () => store.roots.map((entry) => ({ path: entry })) }));
vi.mock('../../src/project-store/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/project-store/index.js')>()),
  getProject: async () => ({ id: 'p1', name: 'App', root: store.roots[0], links: [] }),
}));
vi.mock('../../src/spawn/roots.js', () => ({ spawned: async () => store.spawned }));
vi.mock('../../src/process/touched.js', () => ({ transcriptEdits: async () => store.edits }));
vi.mock('../../src/git/repo-files.js', () => ({ readChangesSince: async () => store.changed }));
const { MAX_TOUCHED_FILES, sessionTouchedFiles } = await import('../../src/process/session-touched.js');

let base: string;
let work: string;
let inner: string;
const session = { id: 's1', projectId: 'p1' } as ManagedSession;
const touched = () => sessionTouchedFiles('p1', session);
const edits = (...list: [string, string | null][]) => { store.edits = { supported: true, missing: false, edits: list.map(([file, at]) => ({ file, at })) }; };
const ownWorktree = (over: object = {}) => ({ sessionId: 's1', removed: false, workspace: { path: inner, baseCommit: 'abc1234' }, ...over });

beforeEach(() => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'hestia-touched-')));
  work = path.join(base, 'work');
  inner = path.join(work, 'trees', 'line');
  mkdirSync(inner, { recursive: true });
  writeFileSync(path.join(work, 'a.ts'), 'a');
  writeFileSync(path.join(inner, 'b.ts'), 'b');
  store.roots = [work, inner];
  store.spawned = [];
  store.changed = [];
  edits();
});
afterEach(() => { rmSync(base, { recursive: true, force: true }); });

describe('from the transcripts', () => {
  it('a file under two roots is the inner one\'s', async () => {
    edits([path.join(inner, 'b.ts'), '2026-10-25T01:00:00.000Z']);
    expect((await touched()).files).toEqual([{ root: inner, path: 'b.ts', lastAt: '2026-10-25T01:00:00.000Z', count: 1 }]);
  });

  it('a root reached through a link: named by the root as the project has it, the same file counted once', async () => {
    const link = path.join(base, 'link');
    symlinkSync(work, link);
    store.roots = [link];
    edits([path.join(link, 'a.ts'), '2026-10-25T02:00:00.000Z'], [path.join(work, 'a.ts'), '2026-10-25T01:00:00.000Z']);
    expect((await touched()).files).toEqual([{ root: link, path: 'a.ts', lastAt: '2026-10-25T02:00:00.000Z', count: 2 }]);
  });

  it('a file deleted since is still named; a root that is gone holds nothing; no time sorts last', async () => {
    store.roots = [work, path.join(base, 'gone')];
    edits([path.join(work, 'z.ts'), null], [path.join(base, 'gone', 'x.ts'), '2026-10-25T03:00:00.000Z'], [path.join(work, 'deleted.ts'), '2026-10-25T01:00:00.000Z']);
    expect((await touched()).files.map((file) => file.path)).toEqual(['deleted.ts', 'z.ts']);
  });

  it('at most 500 files, saying there are more', async () => {
    edits(...Array.from({ length: MAX_TOUCHED_FILES + 1 }, (_, index): [string, null] => [path.join(work, `f${index}.ts`), null]));
    const result = await touched();
    expect(result.files).toHaveLength(500);
    expect(result.truncated).toBe(true);
  });
});

describe('from git', () => {
  it('a session in a worktree of its own: what git says changed, less what the view won\'t open', async () => {
    store.spawned = [ownWorktree()];
    store.changed = ['b.ts', '.env'];
    expect(await touched()).toEqual({ source: 'git', files: [{ root: inner, path: 'b.ts', lastAt: null, count: 1 }], missing: false, truncated: false });
  });

  it('its worktree removed, or no longer one of the roots: the transcripts instead', async () => {
    store.spawned = [ownWorktree({ removed: true })];
    expect((await touched()).source).toBe('transcript');
    store.spawned = [ownWorktree()];
    store.roots = [work];
    expect((await touched()).source).toBe('transcript');
  });
});
