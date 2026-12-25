import { describe, expect, it } from 'vitest';
import { relocatePath } from '../../src/contract/folderMove.js';
import { relocateSpawnRecord, type SpawnWorkspace } from '../../src/contract/workspace.js';

// contract/folderMove.ts relocatePath: which paths a move touches
// (docs/specs/folder-move.md §1 路徑對應), and a spawn record moved with it.

describe('relocatePath', () => {
  it('moves the folder itself and every path below it', () => {
    expect(relocatePath('/a/foo', '/a/foo', '/b/bar')).toBe('/b/bar');
    expect(relocatePath('/a/foo/src/x.ts', '/a/foo', '/b/bar')).toBe('/b/bar/src/x.ts');
  });

  it('splits on path segments: a sibling sharing the name\'s start is left alone', () => {
    expect(relocatePath('/a/foobar', '/a/foo', '/b/bar')).toBeNull();
    expect(relocatePath('/a/foo-old/x', '/a/foo', '/b/bar')).toBeNull();
    expect(relocatePath('/a', '/a/foo', '/b/bar')).toBeNull();
  });

  it('reads a trailing slash on any side as none', () => {
    expect(relocatePath('/a/foo/', '/a/foo', '/b/bar')).toBe('/b/bar');
    expect(relocatePath('/a/foo/x', '/a/foo/', '/b/bar/')).toBe('/b/bar/x');
  });

  it('treats / as holding everything', () => {
    expect(relocatePath('/x/y', '/', '/z')).toBe('/z/x/y');
    expect(relocatePath('/a/x', '/a', '/')).toBe('/x');
  });
});

describe('relocateSpawnRecord', () => {
  const workspace: SpawnWorkspace = { isolation: 'worktree', repoRoot: '/w/app', path: '/w/app-worktrees/f1/api', worktree: '/w/app-worktrees/f1', branch: 'fork/f1', baseCommit: null };
  const record = { id: 'f1', workspace, briefFile: '/w/app-worktrees/f1/api/.hestia/forks/f1/brief.md', folder: '/w/app/api' };

  it('moves its repo and folder when the repo moved, its worktree left where it is', () => {
    const moved = relocateSpawnRecord(record, (p) => relocatePath(p, '/w/app', '/w/game'));
    expect(moved).toEqual({ ...record, workspace: { ...workspace, repoRoot: '/w/game' }, folder: '/w/game/api' });
  });

  it('is null when nothing of it moved', () => {
    expect(relocateSpawnRecord(record, (p) => relocatePath(p, '/elsewhere', '/x'))).toBeNull();
  });
});
