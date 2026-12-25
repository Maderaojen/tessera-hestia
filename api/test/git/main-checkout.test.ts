import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pushBranch } from '../../src/git/landing.js';
import { commonDirOf, mainCheckoutFor, mainCheckoutOf } from '../../src/git/main-checkout.js';
import { commit, git, originWithCheckout } from '../support/git-repo.js';

// A ticket's worktree may be parked (ADR 0107): what is about one of its
// commits runs in the repo's main checkout — found from the worktree while
// it is there, else from the projects' folders by who has the commit — and
// its branch is pushed to origin before it goes.

let dir: string;

beforeAll(async () => {
  dir = await realpath(await mkdtemp(path.join(tmpdir(), 'hestia-main-checkout-')));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

function setUp(name: string) {
  const { origin, checkout } = originWithCheckout(dir, name);
  const tree = path.join(dir, `${name}-ticket`);
  git(checkout, 'worktree', 'add', '-q', '-b', 'ticket/x', tree);
  return { origin, checkout, tree };
}

describe('the main checkout of a worktree\'s repo', () => {
  it('is found from the worktree, and from the main checkout itself', async () => {
    const { checkout, tree } = setUp('found');
    expect(await mainCheckoutOf(tree)).toBe(checkout);
    expect(await mainCheckoutOf(checkout)).toBe(checkout);
    expect(await mainCheckoutOf(path.join(dir, 'nowhere'))).toBeNull();
  });

  it('shares one common .git with its worktrees (commonDirOf); none outside a repo', async () => {
    const { checkout, tree } = setUp('common');
    expect(await commonDirOf(tree)).toBe(path.join(checkout, '.git'));
    expect(await commonDirOf(path.join(checkout))).toBe(path.join(checkout, '.git'));
    expect(await commonDirOf(path.join(dir, 'nowhere'))).toBeNull();
  });

  it('once the worktree is gone, is the project folder\'s repo that has the commit', async () => {
    const other = setUp('other');
    const { checkout, tree } = setUp('mine');
    const made = commit(tree, 'work');
    git(checkout, 'worktree', 'remove', tree);
    expect(await mainCheckoutFor(tree, made, async () => [other.checkout, checkout])).toBe(checkout);
    expect(await mainCheckoutFor(tree, 'f'.repeat(40), async () => [other.checkout, checkout])).toBeNull();
  });
});

describe('pushing a branch', () => {
  it('puts it on origin under the same name', async () => {
    const { origin, checkout, tree } = setUp('push');
    const made = commit(tree, 'work');
    expect(await pushBranch(checkout, 'ticket/x')).toEqual({ ok: true });
    expect(git(origin, 'rev-parse', 'refs/heads/ticket/x')).toBe(made);
  });

  it('says there is no origin', async () => {
    const lone = path.join(dir, 'lone');
    git(dir, 'init', '-q', lone);
    commit(lone, 'init');
    expect(await pushBranch(lone, 'main')).toMatchObject({ ok: false, code: 'no_remote' });
  });
});
