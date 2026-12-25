import { git, GitError } from './run.js';
import { keptAnswers } from './kept-answers.js';
import { BRANCH_REF, configFiles, fileStamps, gitDirsOf, refFiles } from './stamps.js';
import { listWorktrees } from './worktree-list.js';
import { COMMIT_SHA, FULL_COMMIT_SHA } from '../contract/commits.js';

// Where a repo's work lands, asked once (docs/specs/worktree-management.md
// 「合併了沒」): which branch is the default one, and whether a commit is
// in it yet. Every reader asks here — a session's branch in the status bar
// (sync/workspace.ts), a ticket's worktree swept once merged (module-host/
// worktrees.ts), a delegation's or branch line's work merged (spawn/
// workspace.ts mergedInto), the worktree overview, the history's leftmost
// branch — so none of them keeps its own idea of 「合併了」.
//
// Since ADR 0085 the main branch on GitHub is the source of truth: a pull
// request is merged there, and this checkout's main only catches up when
// it is pulled (rollout's deploy-reports after each dev deploy, `land.sh --wait`). So a
// commit counts as landed once the default branch has it here OR as last
// fetched from origin, and also when the branch the main checkout has out
// has it (a delegation merged into whatever the user is on). The reads
// don't fetch: one that runs every few seconds stays off the network.
// fetchDefault is asked for apart, by the ticket worktrees' sweep, for a
// repo whose main checkout nobody pulls (the shared libs beside the app,
// ADR 0090): it updates origin's default branch as known here and nothing
// else — no checkout, no local branch moves.
//
// Removing a branch is another question — what `git branch -d` itself
// accepts (worktree.ts isMerged) — asked only where a branch is deleted.

// Asked for every session every few seconds (sync/workspace.ts) and by
// every sweep: kept until the files git reads them from change
// (stamps.ts), so a dozen sessions on one repo don't each start git.
const defaultNames = keptAnswers<[string, string]>();
const chosenDefault = keptAnswers<string | null>();
const commitsKnown = keptAnswers<string>();
const refTips = keptAnswers<string>();
const reachable = keptAnswers<boolean>();
// 'unknown': git couldn't tell — never kept, asked again next time (can't tell is not no).
const equivalents = keptAnswers<'yes' | 'no' | 'unknown'>();


export function __forgetLandingAnswersForTests(): void {
  for (const table of [defaultNames, chosenDefault, commitsKnown, refTips, reachable, equivalents]) table.clear();
}

/** The first candidate `known` has: the one origin/HEAD names, init.defaultBranch, then main, master, trunk. */
export async function defaultBranch(cwd: string, known?: ReadonlySet<string>): Promise<string | null> {
  const dirs = await gitDirsOf(cwd);
  const named = await defaultNames.stamped(
    dirs?.gitDir ?? '',
    dirs && await fileStamps([...refFiles(dirs, 'refs/remotes/origin/HEAD'), ...configFiles(dirs)]),
    () => Promise.all([
      git(cwd, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], { okExitCodes: [1, 128] }),
      git(cwd, ['config', '--get', 'init.defaultBranch'], { okExitCodes: [1] }),
    ]),
  );
  const candidates = [named[0].trim().replace(/^origin\//, ''), named[1].trim(), 'main', 'master', 'trunk'].filter(Boolean);
  if (known) return candidates.find((name) => known.has(name)) ?? null;
  // Which of them is a branch here or on origin: their ref files say.
  const refs = candidates.flatMap((name) => [`refs/heads/${name}`, `refs/remotes/origin/${name}`]);
  const stamp = dirs && refs.every((ref) => BRANCH_REF.test(ref)) ? await fileStamps(refs.flatMap((ref) => refFiles(dirs, ref))) : null;
  return chosenDefault.stamped(`${dirs?.commonDir ?? ''}\0${candidates.join('\0')}`, stamp, async () => {
    const names = await branchNames(cwd);
    return candidates.find((name) => names.has(name)) ?? null;
  });
}

/** Local branches and origin's (without `origin/`): what a default branch may be when no set is given. */
async function branchNames(cwd: string): Promise<Set<string>> {
  const out = await git(cwd, ['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes/origin']);
  const names = new Set<string>();
  for (const line of out.split('\n')) {
    const ref = line.trim();
    if (ref.startsWith('refs/heads/')) names.add(ref.slice('refs/heads/'.length));
    else if (ref.startsWith('refs/remotes/origin/') && ref !== 'refs/remotes/origin/HEAD') names.add(ref.slice('refs/remotes/origin/'.length));
  }
  return names;
}

/**
 * The main checkout's branch (from any worktree of the repo), or its
 * commit when detached (`head` only then); null when git lists none. From
 * the repo's kept worktree list (worktree-list.ts).
 */
async function mainCheckout(cwd: string): Promise<{ branch: string | null; head: string | null } | null> {
  const first = (await listWorktrees(cwd))[0];
  if (!first || (!first.head && !first.branch)) return null;
  return { branch: first.branch, head: first.branch ? null : first.head };
}

/**
 * The commit `ref` (a ref or a commit) is at; '' when there is none. A
 * full commit id git knows stays known; a branch's ref is kept while its
 * files are the same.
 */
export async function commitOf(cwd: string, ref: string): Promise<string> {
  const read = async () => (await git(cwd, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`], { okExitCodes: [1, 128] })).trim();
  if (FULL_COMMIT_SHA.test(ref)) return commitsKnown.forGood(`${cwd}\0${ref}`, read, (found) => found !== '');
  const dirs = BRANCH_REF.test(ref) ? await gitDirsOf(cwd) : null;
  return refTips.stamped(`${dirs?.commonDir ?? ''}\0${ref}`, dirs && await fileStamps(refFiles(dirs, ref)), read);
}

/** Whether `ref` (a ref or a commit) has `commit`; false when either isn't there. */
export async function contains(cwd: string, ref: string, commit: string): Promise<boolean> {
  const tip = await commitOf(cwd, ref);
  if (!tip) return false;
  const read = async () => (await git(cwd, ['rev-list', '--max-count=1', '--end-of-options', commit, `^${tip}`])).trim() === '';
  // Whether one commit has another never changes.
  return FULL_COMMIT_SHA.test(commit) && FULL_COMMIT_SHA.test(tip) ? reachable.forGood(`${cwd}\0${tip}\0${commit}`, read) : read();
}

/**
 * Whether `ref` has every change `commit` brings since they parted, under
 * other commit ids: the branch was cherry-picked, squashed, or rebased
 * after its pull request merged (2026-12-11, Q-T1153). Either of:
 * - every commit of it has one with the same patch in `ref` (`git cherry`
 *   lists only `-`): the copies stay equal however main moved since;
 * - merging it into `ref` would change nothing (`git merge-tree`, no
 *   conflict, the result is `ref`'s own tree): a squash merge, whose one
 *   commit is no single commit's patch.
 * False when it brings no change at all (empty commits, or ones undoing
 * each other), and when git can't tell (an error, a time-out, a git without
 * merge-tree --write-tree): a branch is only ever let go of when this is
 * proven. That false isn't kept: the next ask runs git again. Not
 * containment: contains() answers that, cheaper.
 */
export async function equivalentIn(cwd: string, ref: string, commit: string): Promise<boolean> {
  const tip = await commitOf(cwd, ref);
  const known = await commitOf(cwd, commit);
  if (!tip || !known) return false;
  // About two commit ids only: an answer git gave never changes.
  const answer = await equivalents.forGood(`${cwd}\0${tip}\0${known}`, async () => {
    try {
      // Something to have: a branch of empty commits, or one whose changes undo each other, brings nothing — not merged.
      // (`a...b`: from where they parted; git refuses two that never met.)
      if (!(await git(cwd, ['diff', '--name-only', '--end-of-options', `${tip}...${known}`])).trim()) return 'no';
      const marks = (await git(cwd, ['cherry', '--end-of-options', tip, known])).split('\n').map((line) => line.trim()).filter(Boolean);
      if (marks.length && marks.every((line) => line.startsWith('- '))) return 'yes';
      // Exit 1 is a conflict: its file names follow the tree, so more than one line is no.
      const merged = (await git(cwd, ['merge-tree', '--write-tree', '--name-only', '--no-messages', '--end-of-options', tip, known], { okExitCodes: [1] }))
        .split('\n').map((line) => line.trim()).filter(Boolean);
      if (merged.length !== 1) return 'no';
      return merged[0] === (await git(cwd, ['rev-parse', '--verify', '--end-of-options', `${tip}^{tree}`])).trim() ? 'yes' : 'no';
    } catch (error) {
      console.error(`[git] equivalence_unknown: ${cwd} ${known} in ${ref}`, error instanceof Error ? error.message : error);
      return 'unknown';
    }
  }, (found) => found !== 'unknown');
  return answer === 'yes';
}

/**
 * The branch `commit` has landed in, read from `cwd` (any worktree of the
 * repo): the main checkout's branch ('HEAD' when it is detached), else
 * the default branch, here or on origin as last fetched; else the default
 * branch when it has every change of `commit` under other ids
 * (equivalentIn). null when none has it yet, or the repo doesn't know the
 * commit.
 */
/**
 * Whether `ref` has `commit`'s change: the commit itself, or every change
 * it brings under other ids (equivalentIn). The one rule for 「在不在裡面」
 * where a ticket's work is followed: landedIn asks it of the default
 * branch, the ledger's deploys of the deployed commit (2026-12-14, Q-T1268:
 * a commit sent by another ticket's pull request landed by its change but
 * never went live by its id).
 */
export async function hasChange(cwd: string, ref: string, commit: string): Promise<boolean> {
  return (await contains(cwd, ref, commit)) || equivalentIn(cwd, ref, commit);
}

export async function landedIn(cwd: string, commit: string): Promise<string | null> {
  const known = await commitOf(cwd, commit);
  if (!known) return null;
  const main = await mainCheckout(cwd);
  if (main?.branch ? await contains(cwd, `refs/heads/${main.branch}`, known) : main?.head ? await contains(cwd, main.head, known) : false) {
    return main?.branch ?? 'HEAD';
  }
  const base = await defaultBranch(cwd);
  if (!base) return null;
  const refs = [`refs/heads/${base}`, `refs/remotes/origin/${base}`];
  for (const ref of refs) {
    if (await contains(cwd, ref, known)) return base;
  }
  for (const ref of refs) {
    if (await equivalentIn(cwd, ref, known)) return base;
  }
  return null;
}

/**
 * The files `commit` changes since it left the default branch (origin's as
 * last fetched, else the local one): what a pull request of it would
 * change. Null when there is no default branch or git doesn't know the
 * commit. For the ledger's tickets on their way to dev (ADR 0088): a change
 * of documents only is live once merged.
 */
export async function branchFiles(cwd: string, commit: string): Promise<string[] | null> {
  const fork = await branchBase(cwd, commit);
  if (!fork) return null;
  const out = await git(cwd, ['diff', '--name-only', '-z', '--end-of-options', fork.mergeBase, commit], { okExitCodes: [128] });
  return out.split('\0').filter(Boolean);
}

/** Where `commit` left the default branch, and which ref of it that was. */
export type BranchBase = { branch: string; ref: string; mergeBase: string };

/**
 * Where `commit` left the default branch: origin's as last fetched, else
 * the local one. A pull request of it changes what differs from there.
 * Null when there is no default branch or the two never met.
 */
export async function branchBase(cwd: string, commit: string): Promise<BranchBase | null> {
  const branch = await defaultBranch(cwd);
  if (!branch) return null;
  for (const ref of [`refs/remotes/origin/${branch}`, `refs/heads/${branch}`]) {
    const mergeBase = (await git(cwd, ['merge-base', '--end-of-options', ref, commit], { okExitCodes: [1, 128] })).trim();
    if (mergeBase) return { branch, ref, mergeBase };
  }
  return null;
}

/** A commit and its subject (its message's first line). */
export type CommitSubject = { sha: string; subject: string };

const MAX_BRANCH_COMMITS = 200;

function subjectsOf(out: string): CommitSubject[] {
  return out.split('\n').filter(Boolean).map((line) => {
    const [sha = '', ...rest] = line.split('\0');
    return { sha, subject: rest.join('\0') };
  }).filter((each) => each.sha);
}

/**
 * The commits `commit` has since it left the default branch (as last
 * fetched from origin, else the local one), oldest first, with their
 * subjects, at most MAX_BRANCH_COMMITS (the latest); null when that can't
 * be told (no default branch, not a repo). For the ledger's record of what
 * a ticket's branch carries (ADR 0093 §4).
 */
export async function branchCommits(cwd: string, commit: string): Promise<CommitSubject[] | null> {
  const base = await defaultBranch(cwd);
  if (!base || !COMMIT_SHA.test(commit)) return null;
  for (const ref of [`refs/remotes/origin/${base}`, `refs/heads/${base}`]) {
    const fork = (await git(cwd, ['merge-base', '--end-of-options', ref, commit], { okExitCodes: [1, 128] })).trim();
    if (!fork) continue;
    const out = await git(cwd, ['log', '--reverse', '--format=%H%x00%s', `--max-count=${MAX_BRANCH_COMMITS}`, `${fork}..${commit}`], { okExitCodes: [128] });
    return subjectsOf(out);
  }
  return null;
}

/**
 * The commits on `branch` since it left `base` (the commit its worktree
 * started from; null: where it left the default branch, as branchCommits)
 * committed (the committer's time: a rebase's commits count when it ran)
 * at `since` or later, full ids, oldest first, at most MAX_BRANCH_COMMITS
 * (the latest); null when that can't be told (no such branch, not a repo).
 * For the ledger's cross-check: commits made on a ticket's branch while a
 * session had it.
 */
export async function commitsSince(cwd: string, branch: string, since: string, base: string | null): Promise<string[] | null> {
  const from = Date.parse(since);
  if (!branch || Number.isNaN(from)) return null;
  const head = `refs/heads/${branch}`;
  let fork = base && COMMIT_SHA.test(base) ? base : null;
  if (!fork) {
    const main = await defaultBranch(cwd);
    if (!main) return null;
    for (const ref of [`refs/remotes/origin/${main}`, `refs/heads/${main}`]) {
      fork = (await git(cwd, ['merge-base', '--end-of-options', ref, head], { okExitCodes: [1, 128] })).trim() || null;
      if (fork) break;
    }
    if (!fork) return null;
  }
  const out = await git(cwd, ['log', '--reverse', '--format=%H %ct', `--max-count=${MAX_BRANCH_COMMITS}`, '--end-of-options', `${fork}..${head}`], { okExitCodes: [128] });
  if (!out.trim()) return [];
  return out.split('\n').filter(Boolean).flatMap((line) => {
    const [sha = '', at = ''] = line.split(' ');
    return sha && Number(at) * 1000 >= Math.floor(from / 1000) * 1000 ? [sha] : [];
  });
}

/**
 * A commit in `cwd`'s repo, by its id or a short one: its full id and when
 * it was committed (the committer's time, ISO); null when the repo hasn't
 * it (or it isn't one), whichever checkout of it asks and whether or not
 * the worktree that made it is still there. For the ledger's cross-check:
 * a 做了's commit in a repo its ticket worked in (Q-T475, ADR 0090).
 */
export async function commitIn(cwd: string, sha: string): Promise<{ sha: string; at: string } | null> {
  if (!COMMIT_SHA.test(sha)) return null;
  try {
    const out = (await git(cwd, ['show', '-s', '--format=%H %ct', '--end-of-options', `${sha}^{commit}`], { okExitCodes: [128] })).trim();
    const [full = '', at = ''] = out.split(' ');
    return COMMIT_SHA.test(full) && at ? { sha: full, at: new Date(Number(at) * 1000).toISOString() } : null;
  } catch {
    return null;
  }
}

/** The subjects of these commits, by id (a commit git doesn't know is left out); null when `cwd` is in no work tree. */
export async function commitSubjects(cwd: string, commits: readonly string[]): Promise<CommitSubject[] | null> {
  const found: CommitSubject[] = [];
  for (const sha of [...new Set(commits)].filter((each) => COMMIT_SHA.test(each)).slice(0, MAX_BRANCH_COMMITS)) {
    try {
      found.push(...subjectsOf(await git(cwd, ['show', '-s', '--format=%H%x00%s', '--end-of-options', sha])));
    } catch (error) {
      if (error instanceof GitError && error.kind === 'not_repo') return null;
    }
  }
  return found;
}

// Fetching is the network: longer than a read.
const FETCH_TIMEOUT_MS = 30_000;

/**
 * Brings origin's default branch as known here (`refs/remotes/origin/<it>`)
 * up to date, and only that: no tags, no FETCH_HEAD, no local branch or
 * checkout touched. False when it couldn't — no origin, no default branch,
 * offline, refused — and the caller goes on with what it last knew.
 */
export async function fetchDefault(cwd: string, timeoutMs = FETCH_TIMEOUT_MS): Promise<boolean> {
  try {
    const url = (await git(cwd, ['remote', 'get-url', 'origin'], { okExitCodes: [2, 128] })).trim();
    if (!url) return false;
    const base = await defaultBranch(cwd);
    if (!base) return false;
    await git(cwd, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', 'origin', `+refs/heads/${base}:refs/remotes/origin/${base}`], { timeoutMs });
    return true;
  } catch (error) {
    console.error(`[git] fetch_default_failed: ${cwd}`, error instanceof Error ? error.message : error);
    return false;
  }
}

// A push sends a whole branch: longer than a fetch of one ref.
const PUSH_TIMEOUT_MS = 60_000;

/**
 * Pushes `branch` to origin under the same name (ADR 0107: a ticket's
 * worktree parked while its preview waits keeps its work on GitHub too).
 * Only that ref, never forced, no tags. The repo's own pre-push hook is
 * not run (`--no-verify`): this is a copy of work in progress, not a
 * delivery — what reaches main still goes through its pull request's
 * checks, and a hook that runs tests would hold the backend for minutes.
 */
export async function pushBranch(cwd: string, branch: string, timeoutMs = PUSH_TIMEOUT_MS): Promise<{ ok: true } | { ok: false; code: 'no_remote' | 'failed'; message: string }> {
  const url = (await git(cwd, ['remote', 'get-url', 'origin'], { okExitCodes: [2, 128] }).catch(() => '')).trim();
  if (!url) return { ok: false, code: 'no_remote', message: 'the repo has no origin' };
  try {
    await git(cwd, ['push', '--quiet', '--no-verify', '--no-tags', '--end-of-options', 'origin', `refs/heads/${branch}:refs/heads/${branch}`], { timeoutMs });
    return { ok: true };
  } catch (error) {
    return { ok: false, code: 'failed', message: error instanceof Error ? error.message : String(error) };
  }
}
