import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, stat } from 'node:fs/promises';
import path from 'node:path';
import type { RepoBranchState, RepoCommitDetail, RepoCommitSummary, RepoCompare, RepoDiff, RepoDiffMode, RepoFileChange, RepoLineStat, RepoRangeKind, RepoStatus } from '../contract/repo.js';
import { parseUnifiedDiff } from './diff-parse.js';
import { DETAIL_FORMAT, SUMMARY_FORMAT, parseCommitDetail, parseDiffTreeFiles, parseLogSummaries } from './log-parse.js';
import { GitError, git } from './run.js';
import { parsePorcelainV2 } from './status-parse.js';
import { keptAnswers } from './kept-answers.js';
import { configFiles, fileStamps, gitDirsOf, placeStamp, refsStamp } from './stamps.js';
import { protectedFolders } from '../host-platform/protected-folders.js';
import { FULL_COMMIT_SHA } from '../contract/commits.js';

// What the project files and git view reads from one project path (`cwd`,
// already realpath'd and fenced by repo-paths.ts). Read-only: nothing here
// writes to the repo, fetches, or takes a lock.

export const MAX_STATUS_FILES = 2000;
export const MAX_UNPUSHED = 100;
export const MAX_COMMIT_FILES = 1000;
// Line counts are left out past this many changed files (statsOmitted).
export const MAX_STAT_FILES = 500;
// Untracked files are counted by reading them: only so many, so large.
export const MAX_UNTRACKED_COUNTED = 200;
export const MAX_UNTRACKED_COUNT_BYTES = 1024 * 1024;

export class CommitNotFoundError extends Error {}

export type RepoInfo = { toplevel: string; prefix: string };

// Asked on every git request, turn and ticket poll, for the same few
// folders (Q-T1063): what doesn't change while git's own files don't is
// kept until they do (stamps.ts). A commit's own content never changes.
const places = keptAnswers<string>();
const remoteLists = keptAnswers<{ name: string; url: string }[]>();
const fetchHeads = keptAnswers<string>();
const commits = keptAnswers<{ sha: string; parents: string[] }>();
// From refs alone, kept while none moved (refsStamp; Q-T1268: the Git
// panel's status every 10 s was seven git, two of them these).
const unpushedReads = keptAnswers<{ base: RepoStatus['unpushedBase']; commits: RepoCommitSummary[] }>();
const fingerprints = keptAnswers<string>();
// A comparison or commit can list up to MAX_COMMIT_FILES files: only so many kept.
export const KEPT_COMMIT_READS = 100;
const compares = keptAnswers<RepoCompare>(Date.now, KEPT_COMMIT_READS);
const details = keptAnswers<RepoCommitDetail>(Date.now, KEPT_COMMIT_READS);

export function __forgetRepoReadsForTests(): void {
  for (const table of [places, remoteLists, fetchHeads, commits, compares, details, unpushedReads, fingerprints]) table.clear();
}

/** The repo the path is in, or null when it isn't in a work tree. */
export async function repoInfo(cwd: string): Promise<RepoInfo | null> {
  let out: string;
  try {
    out = await places.stamped(cwd, await placeStamp(cwd), () => git(cwd, ['rev-parse', '--is-inside-work-tree', '--show-toplevel', '--show-prefix']));
  } catch (error) {
    if (error instanceof GitError && error.kind === 'not_repo') return null;
    throw error;
  }
  const [inside, toplevel, prefix] = out.split('\n');
  if (inside !== 'true' || !toplevel) return null;
  return { toplevel, prefix: prefix ?? '' };
}

/**
 * The repo's remotes: each name with its address as git fetches it
 * (`git remote get-url`, insteadOf applied); null when `cwd` isn't in a
 * work tree. A remote whose address can't be read is left out.
 */
export async function readRemotes(cwd: string): Promise<{ name: string; url: string }[] | null> {
  // Remotes and their addresses live in the config files alone.
  const dirs = await gitDirsOf(cwd);
  try {
    const remotes = await remoteLists.stamped(dirs?.commonDir ?? '', dirs && await fileStamps(configFiles(dirs)), async () => {
      const names = (await git(cwd, ['remote'])).split('\n').map((name) => name.trim()).filter(Boolean);
      const found: { name: string; url: string }[] = [];
      for (const name of names) {
        try {
          const url = (await git(cwd, ['remote', 'get-url', name])).trim();
          if (url) found.push({ name, url });
        } catch {
          // One that can't be read: the others still are.
        }
      }
      return found;
    });
    return remotes.map((remote) => ({ ...remote }));
  } catch (error) {
    if (error instanceof GitError && error.kind === 'not_repo') return null;
    throw error;
  }
}

/** When the repo last fetched: FETCH_HEAD's time. */
export async function lastFetchAt(cwd: string): Promise<string | null> {
  const fetchHead = (await fetchHeads.stamped(cwd, await placeStamp(cwd), () => git(cwd, ['rev-parse', '--git-path', 'FETCH_HEAD']))).trim();
  await protectedFolders().ensure(cwd);
  try {
    return (await stat(path.resolve(cwd, fetchHead))).mtime.toISOString();
  } catch {
    return null;
  }
}

/** Changes whenever a local branch or HEAD moves. */
export async function refsFingerprint(cwd: string, headOid: string | null): Promise<string> {
  const stamp = await stampOfRefs(cwd);
  const refs = await fingerprints.stamped(cwd, stamp, () => git(cwd, ['for-each-ref', '--format=%(refname)%00%(objectname)', 'refs/heads']));
  return createHash('sha1').update(refs).update(`HEAD ${headOid ?? ''}`).digest('hex');
}

async function stampOfRefs(cwd: string): Promise<string | null> {
  const dirs = await gitDirsOf(cwd);
  return dirs && await refsStamp(dirs);
}

export async function readWorkingState(cwd: string, prefix: string): Promise<{ branch: RepoBranchState; files: RepoFileChange[] }> {
  const out = await git(cwd, [
    'status', '--porcelain=v2', '--branch', '-z', '--untracked-files=normal', '--ignore-submodules=dirty', '--find-renames', '--', '.',
  ]);
  return parsePorcelainV2(out, prefix);
}

/**
 * The commits HEAD has that its upstream (or, with none, every remote) doesn't.
 * An upstream gone from the remote (its branch deleted once merged: git
 * status's `[gone]`, no ahead/behind counts) is none: `@{upstream}` names
 * nothing then, and asking git for it fails the whole status.
 */
export async function readUnpushed(cwd: string, branch: RepoBranchState): Promise<{ base: RepoStatus['unpushedBase']; commits: RepoCommitSummary[] }> {
  const refs = await stampOfRefs(cwd);
  const stamp = refs && `${refs}|${branch.oid ?? ''}|${branch.upstream ?? ''}|${branch.ahead ?? ''}|${branch.unborn ? 1 : 0}`;
  const found = await unpushedReads.stamped(cwd, stamp, () => readUnpushedNow(cwd, branch));
  return { base: found.base, commits: found.commits.map((commit) => ({ ...commit })) };
}

async function readUnpushedNow(cwd: string, branch: RepoBranchState): Promise<{ base: RepoStatus['unpushedBase']; commits: RepoCommitSummary[] }> {
  const log = (range: string[]) => git(cwd, ['log', '-z', `--format=${SUMMARY_FORMAT}`, '-n', String(MAX_UNPUSHED + 1), ...range, '--']);
  if (branch.upstream && branch.ahead !== null && !branch.unborn) {
    return { base: 'upstream', commits: parseLogSummaries(await log(['@{upstream}..HEAD'])) };
  }
  const remotes = (await git(cwd, ['remote'])).trim();
  if (!remotes) return { base: 'none', commits: [] };
  if (branch.unborn) return { base: 'remotes', commits: [] };
  return { base: 'remotes', commits: parseLogSummaries(await log(['HEAD', '--not', '--remotes'])) };
}

// An untracked file's lines, all added: read rather than asked of git
// (which has nothing to diff it against). null for a binary file (a NUL
// in it) and for one too large or gone; untracked folders aren't counted.
async function countUntracked(cwd: string, relative: string): Promise<RepoLineStat | null> {
  if (relative.endsWith('/')) return null;
  let handle;
  const file = path.join(cwd, relative);
  // git itself runs as its own process; these reads take one of the
  // backend's few file threads, so a guarded folder is asked about first.
  await protectedFolders().ensure(cwd);
  try {
    // A regular file of its own only: a link may point anywhere (outside the
    // project too), and opening a pipe waits for a writer, holding the
    // whole status up. Checked before opening, and opened not following a
    // link nor waiting, in case it changed in between.
    if (!(await lstat(file)).isFile()) return null;
    handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = await handle.stat();
    if (!info.isFile() || info.size > MAX_UNTRACKED_COUNT_BYTES) return null;
    const bytes = await handle.readFile();
    if (bytes.includes(0)) return { additions: null, deletions: null };
    let lines = 0;
    for (const byte of bytes) if (byte === 0x0a) lines += 1;
    // A last line without its newline is still a line.
    if (bytes.length > 0 && bytes[bytes.length - 1] !== 0x0a) lines += 1;
    return { additions: lines, deletions: 0 };
  } catch {
    return null;
  } finally {
    await handle?.close();
  }
}

/** A folder's branch, its own changed files and its unpushed commits (none when that can't be told); null outside a work tree or when git can't say. */
export async function folderWorkingState(cwd: string): Promise<{ branch: RepoBranchState; files: RepoFileChange[]; unpushed: RepoCommitSummary[] } | null> {
  try {
    const info = await repoInfo(cwd);
    if (!info) return null;
    const { branch, files } = await readWorkingState(cwd, info.prefix);
    const { commits } = await readUnpushed(cwd, branch).catch(() => ({ commits: [] }));
    return { branch, files, unpushed: commits };
  } catch {
    return null;
  }
}

/**
 * Each changed file's lines added and removed, on each side: the index
 * against HEAD (staged), the work tree against the index (unstaged). Null
 * when there are too many files to be worth it, or git fails or runs out
 * of time — the status is sent without them then, never refused for them.
 */
export async function readChangeStats(cwd: string, prefix: string, files: RepoFileChange[]): Promise<RepoFileChange[] | null> {
  if (files.length > MAX_STAT_FILES) return null;
  const numstat = (staged: boolean) => git(cwd, ['diff', ...(staged ? ['--cached'] : []), '--no-ext-diff', '--no-textconv', '--raw', '--numstat', '-z', '-M', '--', '.']);
  try {
    const [stagedOut, unstagedOut] = await Promise.all([numstat(true), numstat(false)]);
    const byPath = (out: string) => new Map(parseDiffTreeFiles(out, prefix).map((file) => [file.path, { additions: file.additions, deletions: file.deletions }]));
    const stagedStats = byPath(stagedOut);
    const unstagedStats = byPath(unstagedOut);
    let counted = 0;
    return await Promise.all(files.map(async (file) => {
      let unstagedStat: RepoLineStat | null = file.unstaged ? unstagedStats.get(file.path) ?? null : null;
      if (file.unstaged === 'untracked') {
        counted += 1;
        unstagedStat = counted <= MAX_UNTRACKED_COUNTED ? await countUntracked(cwd, file.path) : null;
      }
      return { ...file, stagedStat: file.staged ? stagedStats.get(file.path) ?? null : null, unstagedStat };
    }));
  } catch {
    return null;
  }
}

export async function readStatus(cwd: string, info: RepoInfo, root: string): Promise<RepoStatus> {
  const { branch, files: all } = await readWorkingState(cwd, info.prefix);
  const listed = all.slice(0, MAX_STATUS_FILES);
  const [unpushed, fetchedAt, fingerprint, withStats] = await Promise.all([
    readUnpushed(cwd, branch),
    lastFetchAt(cwd),
    refsFingerprint(cwd, branch.oid),
    readChangeStats(cwd, info.prefix, listed),
  ]);
  return {
    root,
    prefix: info.prefix,
    branch,
    lastFetchAt: fetchedAt,
    ...(withStats ? {} : { statsOmitted: true }),
    files: withStats ?? listed,
    filesTruncated: all.length > MAX_STATUS_FILES,
    unpushedBase: unpushed.base,
    unpushed: unpushed.commits.slice(0, MAX_UNPUSHED),
    unpushedTruncated: unpushed.commits.length > MAX_UNPUSHED,
    refsFingerprint: fingerprint,
  };
}

const DIFF_ARGS = ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '-M', '-U3'];

async function emptyTree(cwd: string): Promise<string> {
  return (await git(cwd, ['hash-object', '-t', 'tree', '/dev/null'])).trim();
}

/** The full sha of a commit, or CommitNotFoundError. `rev` is a hex sha. */
export async function resolveCommit(cwd: string, rev: string): Promise<{ sha: string; parents: string[] }> {
  const read = async () => {
    let out: string;
    try {
      // One git: `^{commit}` fails for anything not a commit, as a missing or ambiguous one.
      out = await git(cwd, ['rev-list', '--parents', '-n', '1', '--end-of-options', `${rev}^{commit}`]);
    } catch (error) {
      if (error instanceof GitError && error.kind === 'failed') throw new CommitNotFoundError(`no commit ${rev}`);
      throw error;
    }
    const [sha, ...parents] = out.trim().split(' ');
    return { sha: sha!, parents };
  };
  const found = FULL_COMMIT_SHA.test(rev) ? await commits.forGood(`${cwd}\0${rev.toLowerCase()}`, read) : await read();
  return { sha: found.sha, parents: [...found.parents] };
}

export type DiffRequest = {
  // Relative to the project path; `orig` is a rename's source.
  path: string;
  orig: string | null;
  mode: RepoDiffMode;
  commit: string | null;
  // mode range: the two commits, and from where (contract RepoDiffMode).
  base?: string | null;
  head?: string | null;
  range?: RepoRangeKind;
  // Whether the file exists in the work tree now.
  exists: boolean;
};

// Whether HEAD points at a commit (a new repo's branch doesn't yet).
async function hasHead(cwd: string): Promise<boolean> {
  return (await git(cwd, ['rev-parse', '--verify', '--quiet', 'HEAD'], { okExitCodes: [1] })).trim() !== '';
}

export async function readDiff(cwd: string, info: RepoInfo, request: DiffRequest): Promise<RepoDiff> {
  const spec = info.prefix + request.path;
  const pathspecs = request.orig ? ['--', spec, info.prefix + request.orig] : ['--', spec];
  const answer = (patch: string, statusOverride?: RepoDiff['status']): RepoDiff => {
    const parsed = parseUnifiedDiff(patch);
    return {
      path: request.path,
      origPath: request.orig,
      mode: request.mode,
      status: statusOverride ?? parsed.status,
      binary: parsed.binary,
      truncated: parsed.truncated,
      hunks: parsed.hunks,
    };
  };

  if (request.mode === 'commit') {
    const { sha, parents } = await resolveCommit(cwd, request.commit ?? '');
    const patch = parents[0]
      ? await git(cwd, [...DIFF_ARGS, parents[0], sha, ...pathspecs])
      : await git(cwd, ['diff-tree', '-p', '--no-color', '--no-ext-diff', '--no-textconv', '--no-commit-id', '-M', '--root', sha, ...pathspecs]);
    return answer(patch);
  }

  if (request.mode === 'range') {
    const [base, head] = await Promise.all([resolveCommit(cwd, request.base ?? ''), resolveCommit(cwd, request.head ?? '')]);
    const span = request.range === 'direct' ? [base.sha, head.sha] : [`${base.sha}...${head.sha}`];
    return answer(await git(cwd, [...DIFF_ARGS, ...span, ...pathspecs]));
  }

  // An untracked folder (a single '…/' entry in status) has no diff of its own.
  if (request.path.endsWith('/')) return answer('', 'untracked');

  let patch: string;
  if (request.mode === 'staged') patch = await git(cwd, [...DIFF_ARGS, '--cached', ...pathspecs]);
  else if (request.mode === 'unstaged') patch = await git(cwd, [...DIFF_ARGS, ...pathspecs]);
  else patch = await git(cwd, [...DIFF_ARGS, await hasHead(cwd) ? 'HEAD' : await emptyTree(cwd), ...pathspecs]);

  if (!patch.trim() && request.mode !== 'staged' && request.exists) {
    // Nothing against the index: an untracked file shows as all-new.
    const tracked = await git(cwd, ['ls-files', '-z', '--', spec]);
    if (!tracked) {
      const relativeToCwd = path.relative(cwd, path.join(info.toplevel, spec)) || '.';
      patch = await git(cwd, ['diff', '--no-index', '--no-color', '--no-ext-diff', '--no-textconv', '--', '/dev/null', relativeToCwd], { okExitCodes: [1] });
      return answer(patch, 'untracked');
    }
  }
  return answer(patch);
}

export async function readCommit(cwd: string, info: RepoInfo, rev: string): Promise<RepoCommitDetail> {
  if (!FULL_COMMIT_SHA.test(rev)) return readCommitNow(cwd, info, rev);
  return structuredClone(await details.forGood(`${cwd}\0${info.prefix}\0${rev.toLowerCase()}`, () => readCommitNow(cwd, info, rev)));
}

async function readCommitNow(cwd: string, info: RepoInfo, rev: string): Promise<RepoCommitDetail> {
  const { sha, parents } = await resolveCommit(cwd, rev);
  const [shown, changed] = await Promise.all([
    git(cwd, ['show', '-s', '-z', '--no-notes', `--format=${DETAIL_FORMAT}`, '--end-of-options', sha]),
    git(cwd, ['diff-tree', '-r', '-z', '-M', '--raw', '--numstat', '--no-commit-id', ...(parents[0] ? [parents[0], sha] : ['--root', sha])]),
  ]);
  const files = parseDiffTreeFiles(changed, info.prefix);
  return {
    ...parseCommitDetail(shown),
    files: files.slice(0, MAX_COMMIT_FILES),
    filesTruncated: files.length > MAX_COMMIT_FILES,
  };
}

/**
 * The files that differ between two commits (contract RepoCompare): from
 * where they met, or tip against tip. Two that never met compare nothing.
 */
export async function readCompare(cwd: string, info: RepoInfo, baseRev: string, headRev: string, range: RepoRangeKind): Promise<RepoCompare> {
  // Two full commit ids: what they differ by never changes.
  if (!FULL_COMMIT_SHA.test(baseRev) || !FULL_COMMIT_SHA.test(headRev)) return readCompareNow(cwd, info, baseRev, headRev, range);
  const key = [cwd, info.prefix, baseRev.toLowerCase(), headRev.toLowerCase(), range].join('\0');
  return structuredClone(await compares.forGood(key, () => readCompareNow(cwd, info, baseRev, headRev, range)));
}

async function readCompareNow(cwd: string, info: RepoInfo, baseRev: string, headRev: string, range: RepoRangeKind): Promise<RepoCompare> {
  const [base, head] = await Promise.all([resolveCommit(cwd, baseRev), resolveCommit(cwd, headRev)]);
  let from = base.sha;
  let mergeBase: string | null = null;
  if (range === 'merge-base') {
    mergeBase = (await git(cwd, ['merge-base', base.sha, head.sha], { okExitCodes: [1] })).trim() || null;
    if (!mergeBase) return { base: base.sha, head: head.sha, range, mergeBase: null, files: [], truncated: false };
    from = mergeBase;
  }
  const changed = await git(cwd, ['diff-tree', '-r', '-z', '-M', '--raw', '--numstat', from, head.sha]);
  const files = parseDiffTreeFiles(changed, info.prefix);
  return { base: base.sha, head: head.sha, range, mergeBase, files: files.slice(0, MAX_COMMIT_FILES), truncated: files.length > MAX_COMMIT_FILES };
}
