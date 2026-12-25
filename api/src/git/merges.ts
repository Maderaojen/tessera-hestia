import { git, GitError } from './run.js';
import { COMMIT_SHA, FULL_COMMIT_SHA } from '../contract/commits.js';

// The pull requests merged into a branch over a range of commits, read from
// the merge commits the forge writes (GitHub: `Merge pull request #N from
// owner/branch`, the pull request's title after a blank line). Only the
// first-parent line: the merges themselves, not the commits they brought.
// Read-only and local (nothing fetched): what this checkout knows. Used by
// the dev deploy timeline (extensions/deploy-timeline) through the module
// host's `git.mergedPullRequests`.

export type MergedPullRequest = { number: number; branch: string; title: string | null; commit: string; mergedAt: string };

const REF = /^[A-Za-z0-9._/-]{1,200}$/;
// GitHub's subject; the owner is left off the branch.
const SUBJECT = /^Merge pull request #(\d+) from ([^\s/]+)\/(\S+)$/;
/** At most this many merges a range: a deploy brings a few. */
export const MAX_MERGES = 200;

/** Parses `git log --format=%H%x00%cI%x00%s%x00%b%x1e` into the merges that are pull requests, in the order given. */
export function parseMerges(out: string): MergedPullRequest[] {
  const found: MergedPullRequest[] = [];
  for (const record of out.split('\x1e')) {
    const [commit, mergedAt, subject, body] = record.replace(/^\n+/, '').split('\0');
    const match = SUBJECT.exec((subject ?? '').trim());
    if (!commit || !mergedAt || !match) continue;
    const title = (body ?? '').split('\n').map((line) => line.trim()).find(Boolean) ?? null;
    found.push({ number: Number(match[1]), branch: match[3]!, title, commit: commit.trim(), mergedAt: mergedAt.trim() });
  }
  return found;
}

// What a range between two full commit ids holds never changes: the dev
// deploy timeline asks for each of its 40 deploys' ranges every time it is
// opened or refreshed (about 80 git processes a minute while it was open,
// 2026-12-08, Q-T1003), so those answers are kept, the oldest dropped past
// this many. A range ending at a ref (`origin/main`) is read every time.
const KEPT_RANGES = 500;
const keptRanges = new Map<string, Promise<unknown>>();

/** `read`, kept under `key` when `fixed` (both ends full commit ids); a null or failed answer isn't kept. */
function keptRange<T>(key: string, fixed: boolean, read: () => Promise<T | null>): Promise<T | null> {
  if (!fixed) return read();
  const hit = keptRanges.get(key) as Promise<T | null> | undefined;
  if (hit) return hit;
  const reading = read();
  keptRanges.set(key, reading);
  if (keptRanges.size > KEPT_RANGES) keptRanges.delete(keptRanges.keys().next().value!);
  const forget = () => { if (keptRanges.get(key) === reading) keptRanges.delete(key); };
  reading.then((value) => { if (value === null) forget(); }, forget);
  return reading;
}

export function __forgetKeptRangesForTests(): void {
  keptRanges.clear();
}

/**
 * The pull requests merged after `from` (null: from the start, the newest
 * MAX_MERGES) up to `to` (a commit or a ref, `origin/main`), oldest first;
 * null when `folder` is in no work tree or doesn't know either end.
 */
export async function mergedPullRequests(folder: string, from: string | null, to: string): Promise<MergedPullRequest[] | null> {
  if (!REF.test(to) || (from !== null && !COMMIT_SHA.test(from))) return null;
  const range = from ? [`^${from}`, to] : [to];
  const fixed = FULL_COMMIT_SHA.test(to) && (from === null || FULL_COMMIT_SHA.test(from));
  const found = await keptRange(`merges\0${folder}\0${from ?? ''}\0${to}`, fixed, async () => {
    try {
      const out = await git(folder, ['log', '--first-parent', '--merges', `--max-count=${MAX_MERGES}`, '--format=%H%x00%cI%x00%s%x00%b%x1e', '--end-of-options', ...range, '--']);
      return parseMerges(out).reverse();
    } catch (error) {
      if (error instanceof GitError) return null;
      throw error;
    }
  });
  return found && found.map((each) => ({ ...each }));
}

/** The commits one merge brought, newest first, at most `max`; `more` how many past those. */
export type MergeCommits = { commits: { sha: string; subject: string }[]; more: number };

/** Parses `git log --format=%h%x00%s` into commits. */
export function parseCommitLines(out: string): { sha: string; subject: string }[] {
  return out.split('\n').map((line) => line.split('\0')).filter(([sha, subject]) => !!sha && subject !== undefined).map(([sha, subject]) => ({ sha: sha!.trim(), subject: subject!.trim() }));
}

/**
 * What a merge commit brought: its second parent's line since the first
 * (`<merge>^1..<merge>^2`, the pull request's own commits), newest first,
 * at most `max`, the rest counted; null when git can't tell (not a merge,
 * not known here).
 */
export async function mergeCommits(folder: string, merge: string, max: number): Promise<MergeCommits | null> {
  if (!COMMIT_SHA.test(merge)) return null;
  const range = `${merge}^1..${merge}^2`;
  const found = await keptRange(`brought\0${folder}\0${merge}\0${max}`, FULL_COMMIT_SHA.test(merge), async () => {
    try {
      const shown = parseCommitLines(await git(folder, ['log', `--max-count=${max}`, '--format=%h%x00%s', '--end-of-options', range, '--']));
      const count = Number((await git(folder, ['rev-list', '--count', '--end-of-options', range, '--'])).trim());
      return { commits: shown, more: Number.isFinite(count) ? Math.max(0, count - shown.length) : 0 };
    } catch (error) {
      if (error instanceof GitError) return null;
      throw error;
    }
  });
  return found && { commits: found.commits.map((each) => ({ ...each })), more: found.more };
}

/**
 * A pull request's page on GitHub from a remote's address, when it is
 * GitHub's: an ssh address on github.com (`<user> at github.com:owner/repo.git`),
 * on an ssh alias for it (a host named `github-…`, as `~/.ssh/config` sets
 * them up), or
 * `https://github.com/owner/repo(.git)`; else null.
 */
