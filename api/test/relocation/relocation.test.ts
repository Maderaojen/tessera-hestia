import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRelocation, pathOwner, RelocationError, type PathMap } from '../../src/relocation/index.js';

// relocation/index.ts: owners registered, a plan that writes nothing, a
// run journalled per owner where one failing leaves the others done, and
// a retry that runs only the failed (ADR 0102 §7).

let dir: string;
beforeEach(async () => { dir = await mkdtemp(path.join(os.tmpdir(), 'hestia-relocation-')); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

/** An owner keeping a list of paths in memory. */
function memoryOwner(id: string, paths: string[], options: { failTimes?: number } = {}) {
  let failures = options.failTimes ?? 0;
  const calls: string[] = [];
  const owner = pathOwner(id, async (map: PathMap, write) => {
    calls.push(write ? 'apply' : 'plan');
    if (write && failures > 0) { failures -= 1; throw new RelocationError('disk_full', 'no room'); }
    const moved = paths.map((p) => map(p));
    if (write) moved.forEach((to, at) => { if (to !== null) paths[at] = to; });
    return moved.filter((to) => to !== null).length;
  });
  return { owner, paths, calls };
}

const move = { mode: 'relink' as const, from: '/w/old', to: '/w/new' };

describe('relocation', () => {
  it('a reroot maps no path and runs only the owners that take part in one, its scope journalled for a retry', async () => {
    const relocation = createRelocation({ dir, newId: () => '00000000-0000-4000-8000-000000000002', log: () => {} });
    const seen: unknown[] = [];
    let fail = true;
    relocation.register(pathOwner('sessions', async (map, write, move) => {
      seen.push([map('/w'), move.reroot?.sessionIds]);
      if (write && fail) { fail = false; throw new RelocationError('disk_full', 'no room'); }
      return 1;
    }, ['move', 'relink', 'reroot']));
    const pins = memoryOwner('folder-pins', ['/w']);
    relocation.register(pins.owner);
    const reroot = { mode: 'reroot' as const, from: '/w', to: '/w/app', reroot: { projectId: 'p1', sessionIds: ['s1'], conversations: [] } };

    const first = await relocation.run(reroot);
    expect(first.owners).toEqual([{ id: 'sessions', status: 'failed', count: 0, error: 'disk_full' }]);
    expect(pins.calls).toEqual([]);
    const again = await relocation.retry(first.id);
    expect(again).toMatchObject({ mode: 'reroot', complete: true, owners: [{ id: 'sessions', status: 'done', count: 1 }] });
    expect(seen).toEqual([[null, ['s1']], [null, ['s1']]]);
  });

  it('plans what each owner would change, writing nothing, leaving out those with nothing', async () => {
    const relocation = createRelocation({ dir });
    const projects = memoryOwner('projects', ['/w/old', '/w/other']);
    const pins = memoryOwner('folder-pins', ['/elsewhere']);
    relocation.register(projects.owner);
    relocation.register(pins.owner);

    expect(await relocation.plan(move)).toEqual([{ id: 'projects', count: 1 }]);
    expect(projects.paths).toEqual(['/w/old', '/w/other']);
  });

  it('runs every owner though one fails, journals it, and a retry runs only the failed one', async () => {
    const relocation = createRelocation({ dir, newId: () => '00000000-0000-4000-8000-000000000001', log: () => {} });
    const sessions = memoryOwner('sessions', ['/w/old/api', '/w/old']);
    const git = memoryOwner('git-worktrees', ['/w/old'], { failTimes: 1 });
    const pins = memoryOwner('folder-pins', ['/w/old/docs']);
    for (const each of [sessions, git, pins]) relocation.register(each.owner);

    const first = await relocation.run(move);
    expect(first).toMatchObject({ id: '00000000-0000-4000-8000-000000000001', mode: 'relink', folder: 'linked', complete: false });
    expect(first.owners).toEqual([
      { id: 'sessions', status: 'done', count: 2 },
      { id: 'git-worktrees', status: 'failed', count: 0, error: 'disk_full' },
      { id: 'folder-pins', status: 'done', count: 1 },
    ]);
    expect(sessions.paths).toEqual(['/w/new/api', '/w/new']);
    expect(pins.paths).toEqual(['/w/new/docs']);
    const journal = JSON.parse(await readFile(path.join(dir, `${first.id}.json`), 'utf8')) as { from: string; to: string; owners: { id: string; status: string }[] };
    expect(journal).toMatchObject({ from: '/w/old', to: '/w/new' });
    expect(journal.owners.map((owner) => owner.status)).toEqual(['done', 'failed', 'done']);

    const again = await relocation.retry(first.id);
    expect(again?.complete).toBe(true);
    expect(again?.owners).toContainEqual({ id: 'git-worktrees', status: 'done', count: 1 });
    // The done ones weren't run again.
    expect(sessions.calls).toEqual(['apply']);
    expect(pins.calls).toEqual(['apply']);
    expect(git.calls).toEqual(['apply', 'apply']);
  });

  it('marks an owner no longer registered as gone on retry, and knows no other run', async () => {
    const relocation = createRelocation({ dir, log: () => {} });
    const ledger = memoryOwner('ledger', ['/w/old'], { failTimes: 1 });
    const unregister = relocation.register(ledger.owner);
    const first = await relocation.run(move);
    unregister();

    expect((await relocation.retry(first.id))?.owners).toEqual([{ id: 'ledger', status: 'failed', count: 0, error: 'owner_gone' }]);
    expect(await relocation.retry('00000000-0000-4000-8000-00000000ffff')).toBeNull();
    expect(await relocation.retry('../../etc/passwd')).toBeNull();
  });

  it('takes each owner id once', () => {
    const relocation = createRelocation({ dir });
    relocation.register(memoryOwner('projects', []).owner);
    expect(() => relocation.register(memoryOwner('projects', []).owner)).toThrow(/already registered/);
  });

  it('says a folder is on the move from before its rename until every owner has the new path', async () => {
    const relocation = createRelocation({ dir, newId: () => '00000000-0000-4000-8000-000000000002', log: () => {} });
    const git = memoryOwner('git-worktrees', ['/w/old'], { failTimes: 1 });
    relocation.register(git.owner);
    const seen: boolean[] = [];

    const first = await relocation.run({ ...move, mode: 'move' }, async () => { seen.push(relocation.moving('/w/old/api')); });
    expect(seen).toEqual([true]);
    expect(first.complete).toBe(false);
    expect(relocation.moving('/w/old/api')).toBe(true);
    expect(relocation.moving('/w/older')).toBe(false);

    expect((await relocation.retry(first.id))?.complete).toBe(true);
    expect(relocation.moving('/w/old/api')).toBe(false);
  });

  it('journals nothing and moves nothing when the rename before it fails', async () => {
    const relocation = createRelocation({ dir });
    const sessions = memoryOwner('sessions', ['/w/old']);
    relocation.register(sessions.owner);
    await expect(relocation.run({ ...move, mode: 'move' }, async () => { throw Object.assign(new Error('x'), { code: 'EXDEV' }); })).rejects.toMatchObject({ code: 'EXDEV' });
    expect(sessions.calls).toEqual([]);
    expect(relocation.moving('/w/old')).toBe(false);
  });
});
