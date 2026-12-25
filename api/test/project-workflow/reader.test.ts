import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WORKFLOW_FILE, WORKFLOW_FILE_MAX_BYTES } from '../../src/contract/workflow.js';
import { repoTools, workflowReader } from '../../src/project-workflow/index.js';
import { git } from '../support/git-repo.js';

// The one reader of a repo's workflow file (src/project-workflow/): the
// default branch's copy, never a ticket branch's; the same from a ticket's
// worktree; the default (with why) when it can't be used.

let dir: string;
const NO_LAND = { PATH: '/nowhere', HOME: '/nowhere' };

beforeAll(async () => {
  dir = await realpath(await mkdtemp(path.join(tmpdir(), 'hestia-workflow-')));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function repo(name: string, file?: string) {
  const top = path.join(dir, name);
  await mkdir(top, { recursive: true });
  git(top, 'init', '-q');
  if (file !== undefined) await writeFile(path.join(top, WORKFLOW_FILE), file);
  git(top, 'add', '-A');
  git(top, 'commit', '-q', '--allow-empty', '-m', 'init');
  return top;
}

describe('workflowReader', () => {
  it('is the default when the repo has no file', async () => {
    const top = await repo('none');
    const resolved = await workflowReader(NO_LAND)(top);
    expect(resolved).toMatchObject({ source: 'default', problems: [] });
    expect(resolved.workflow.steps.map((step) => step.key)).toEqual(['checks', 'pr', 'merged', 'you']);
  });

  it('reads the default branch\'s file, from the main folder and from a ticket\'s worktree alike', async () => {
    const top = await repo('declared', JSON.stringify({ version: 1, land: { run: 'land' }, steps: [{ key: 'checks', from: 'turn-evidence' }] }));
    const tree = path.join(dir, 'declared-ticket');
    git(top, 'worktree', 'add', '-q', '-b', 'ticket/x', tree);
    const read = workflowReader(NO_LAND);
    for (const folder of [top, tree, path.join(tree, '.')]) {
      const resolved = await read(folder);
      expect(resolved).toMatchObject({ source: 'file', workflow: { land: { run: 'land' }, steps: [{ key: 'checks' }] } });
    }
  });

  it('ignores a ticket branch\'s change to the file until it is merged', async () => {
    const top = await repo('gate', JSON.stringify({ version: 1, confirm: { run: 'run taps' } }));
    const tree = path.join(dir, 'gate-ticket');
    git(top, 'worktree', 'add', '-q', '-b', 'ticket/lift', tree);
    await writeFile(path.join(tree, WORKFLOW_FILE), JSON.stringify({ version: 1 }));
    git(tree, 'commit', '-q', '-am', 'no gate');
    const read = workflowReader(NO_LAND);
    expect((await read(tree)).workflow.confirm).toEqual({ run: 'run taps' });
    // Uncommitted in the main folder: not on the branch either.
    await writeFile(path.join(top, WORKFLOW_FILE), JSON.stringify({ version: 1 }));
    expect((await read(top)).workflow.confirm).toEqual({ run: 'run taps' });
    git(top, 'checkout', '-q', '--', WORKFLOW_FILE);
    // Merged: in effect (the cache follows the default branch's commit).
    git(top, 'merge', '-q', '--ff-only', 'ticket/lift');
    expect((await read(tree)).workflow.confirm).toBeUndefined();
  });

  it('falls back to the default, saying why, for a file it can\'t use', async () => {
    const read = workflowReader(NO_LAND);
    const broken = await read(await repo('broken', '{ not json'));
    expect(broken.source).toBe('default');
    expect(broken.problems[0]).toContain('not JSON');
    const wrong = await read(await repo('wrong', JSON.stringify({ version: 1, steps: [{ key: 'dev', from: 'magic' }] })));
    expect(wrong).toMatchObject({ source: 'default' });
    expect(wrong.problems[0]).toContain('steps[0].from');
    const big = await read(await repo('big', JSON.stringify({ version: 1, pad: 'x'.repeat(WORKFLOW_FILE_MAX_BYTES) })));
    expect(big.problems[0]).toContain('larger than');
  });

  it('is the default with no way to land outside a repo', async () => {
    const outside = path.join(dir, 'not-a-repo');
    await mkdir(outside, { recursive: true });
    expect(await workflowReader(NO_LAND)(outside)).toMatchObject({ source: 'default', problems: [], workflow: { steps: [{ key: 'checks' }, { key: 'pr' }, { key: 'merged' }, { key: 'you' }] } });
  });
});

describe('repoTools', () => {
  it('finds an executable land.sh and `land` on PATH or in ~/.local/bin', async () => {
    const top = path.join(dir, 'tools');
    await mkdir(path.join(top, 'scripts'), { recursive: true });
    await writeFile(path.join(top, 'scripts', 'land.sh'), '#!/bin/sh\n');
    const home = path.join(dir, 'tools-home');
    await mkdir(path.join(home, '.local', 'bin'), { recursive: true });
    const env = { PATH: path.join(dir, 'nowhere'), HOME: home };
    expect(await repoTools(top, env)).toEqual({ landScript: false, landCommand: false });
    await chmod(path.join(top, 'scripts', 'land.sh'), 0o755);
    await writeFile(path.join(home, '.local', 'bin', 'land'), '#!/bin/sh\n', { mode: 0o755 });
    expect(await repoTools(top, env)).toEqual({ landScript: true, landCommand: true });
  });
});
