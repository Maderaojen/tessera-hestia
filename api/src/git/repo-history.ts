import type { RepoLogPage, RepoRefs } from '../contract/repo.js';
import { BRANCH_FORMAT, SUMMARY_FORMAT, parseBranchRefs, parseLogSummaries, parseRefTips } from './log-parse.js';
import { lastFetchAt, refsFingerprint } from './repo-reader.js';
import { defaultBranch } from './landing.js';
import { git } from './run.js';

// The history the git graph draws: the local branches and HEAD, and their commits a page at a
// time. Lanes are laid out by the client (@maderaojen/git-graph in the web app);
// this only reads git. Local branches only — no remote branches, no tags,
// never a fetch.

export const LOG_PAGE_DEFAULT = 200;
export const LOG_PAGE_MAX = 500;
export const MAX_UNPUSHED_SHAS = 1000;

/** A cursor from before a branch or HEAD moved. */
export class RepoChangedError extends Error {}
/** A cursor this server didn't hand out. */
export class BadCursorError extends Error {}

// b: the branches a filtered history walks, so a page isn't asked of others.
type Cursor = { skip: number; fp: string; b?: string };

export function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString('base64url');
}

export function decodeCursor(text: string): Cursor {
  try {
    const value = JSON.parse(Buffer.from(text, 'base64url').toString('utf8')) as Partial<Cursor>;
    if (Number.isSafeInteger(value.skip) && (value.skip ?? -1) >= 0 && typeof value.fp === 'string' && (value.b === undefined || typeof value.b === 'string')) {
      return value.b === undefined ? { skip: value.skip!, fp: value.fp } : { skip: value.skip!, fp: value.fp, b: value.b };
    }
  } catch {
    // Falls through to the error below.
  }
  throw new BadCursorError('not a cursor');
}

/** Where HEAD is: on a branch (oid null before its first commit), or detached. */
export async function readHead(cwd: string): Promise<RepoRefs['head']> {
  const [branch, oid] = await Promise.all([
    git(cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD'], { okExitCodes: [1] }),
    git(cwd, ['rev-parse', '--verify', '--quiet', 'HEAD'], { okExitCodes: [1] }),
  ]);
  return { branch: branch.trim() || null, oid: oid.trim() || null };
}

// The history's starting points: every local branch, and HEAD when it's
// detached (a branch's HEAD adds nothing — switching branch changes no row).
function logStarts(head: RepoRefs['head']): string[] {
  return head.branch === null && head.oid !== null ? ['--branches', 'HEAD'] : ['--branches'];
}

export async function readRefs(cwd: string): Promise<RepoRefs> {
  const [heads, remoteRefs, head, remotes, fetchedAt] = await Promise.all([
    git(cwd, ['for-each-ref', `--format=${BRANCH_FORMAT}`, 'refs/heads']),
    git(cwd, ['for-each-ref', '--format=%(refname)%00%(objectname)', 'refs/heads', 'refs/remotes']),
    readHead(cwd),
    git(cwd, ['remote']),
    lastFetchAt(cwd),
  ]);
  const branches = parseBranchRefs(heads, parseRefTips(remoteRefs));
  const hasRemote = remotes.trim() !== '';
  const unpushed = hasRemote && (branches.length > 0 || head.oid !== null)
    ? (await git(cwd, ['rev-list', '-n', String(MAX_UNPUSHED_SHAS), ...logStarts(head), '--not', '--remotes', '--'])).split('\n').filter(Boolean)
    : [];
  return {
    head,
    defaultBranch: await defaultBranch(cwd, new Set(branches.map((branch) => branch.name))),
    branches,
    unpushed,
    unpushedBase: hasRemote ? 'remotes' : 'none',
    fingerprint: await refsFingerprint(cwd, head.oid),
    lastFetchAt: fetchedAt,
  };
}

/**
 * The local branches among `names`, as git lists them: only these are ever
 * handed to git, never what was asked for.
 */
export async function localBranches(cwd: string, names: readonly string[]): Promise<string[]> {
  const local = new Set((await git(cwd, ['for-each-ref', '--format=%(refname:short)', 'refs/heads'])).split('\n').filter(Boolean));
  return [...new Set(names)].filter((name) => local.has(name)).sort();
}

/**
 * One page of the history; `cursor` from the page before, null for the
 * first. `branches`: only those local branches (already matched by
 * localBranches), null for all of them.
 */
export async function readLogPage(cwd: string, cursor: string | null, limit: number, branches: string[] | null = null): Promise<RepoLogPage> {
  const only = branches === null ? undefined : branches.join(',');
  let skip = 0;
  let refs: RepoRefs | null = null;
  let head: RepoRefs['head'];
  let fingerprint: string;
  if (cursor === null) {
    refs = await readRefs(cwd);
    head = refs.head;
    fingerprint = refs.fingerprint;
  } else {
    const decoded = decodeCursor(cursor);
    head = await readHead(cwd);
    fingerprint = await refsFingerprint(cwd, head.oid);
    if (decoded.b !== only) throw new BadCursorError('a cursor for other branches');
    if (fingerprint !== decoded.fp) throw new RepoChangedError('a branch moved since the last page');
    skip = decoded.skip;
  }
  if (refs && branches !== null) refs = { ...refs, branches: refs.branches.filter((branch) => branches.includes(branch.name)) };
  if (branches !== null && branches.length === 0) return { commits: [], nextCursor: null, refs };

  // Nothing to walk yet: no commit on any branch, HEAD unborn.
  const hasBranches = (await git(cwd, ['for-each-ref', '--count=1', '--format=x', 'refs/heads'])).trim() !== '';
  if (!hasBranches && head.oid === null) return { commits: [], nextCursor: null, refs };

  const out = await git(cwd, [
    'log', '-z', '--topo-order', `--format=${SUMMARY_FORMAT}`, `--skip=${skip}`, '-n', String(limit + 1),
    ...(branches === null ? logStarts(head) : branches.map((name) => `refs/heads/${name}`)), '--',
  ]);
  const commits = parseLogSummaries(out);
  return {
    commits: commits.slice(0, limit),
    nextCursor: commits.length > limit ? encodeCursor({ skip: skip + limit, fp: fingerprint, ...(only === undefined ? {} : { b: only }) }) : null,
    refs,
  };
}
