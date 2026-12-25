import { childEnv } from '../programs/child-env.js';
import { AUTO_MERGE_METHODS, MERGE_STATES, type AutoMergeMethod, type MergeState, type PullRequestState } from '../contract/pullRequests.js';
import { runProgram, type ProgramFailure } from '../programs/run-program.js';
import { FULL_COMMIT_SHA } from '../contract/commits.js';

// What the host can see of a branch's pull request (ADR 0088): the one
// adapter to the forge's CLI, so nothing else knows it is GitHub's. The
// checks run on runners the host can't hear from, so the host asks, in the
// repo's folder with gh's own login on this host:
// - its checks: `gh pr checks <branch> --json name,bucket,link` (`bucket`: pass,
//   fail, pending, skipping, cancel). A cancelled check is no failure
//   (2026-12-15, ADR 0122 D12: a run replaced by a newer push, or stopped,
//   sent its ticket back to the AI): `cancelled`, with the runs it was in
//   (from `link`), for `rerun`;
// - whether it has one at all, its head and its number: `gh pr view
//   <branch> --json state,headRefOid,number,autoMergeRequest,mergeStateStatus`
//   (OPEN, MERGED, CLOSED) — so the ledger finds a ticket worktree's pull
//   request itself, however it was opened, and can say which one it is
//   (PR #N); with whether auto-merge is on (and how it merges) and whether
//   GitHub says it can merge now (mergeStateStatus, lower case: clean,
//   behind, blocked…; contract/pullRequests.ts MERGE_STATES), for a pull request GitHub doesn't merge;
// - turning its auto-merge off and on again (`rearm`): `gh pr merge
//   <branch> --disable-auto`, then `gh pr merge <branch> --auto --<method>`
//   (2026-12-05: what got PR #290 merged after GitHub sat on it);
// - running a check again (`rerun`, 2026-12-15, ADR 0122): `gh run rerun
//   <run> --failed` for each run of the checks named — a check of the
//   forge's own machinery (`pr / queue`) failing, or one cancelled, is run
//   once more before anyone is told;
// - turning its auto-merge off (`disableAuto`, 2026-12-15, ADR 0122 D16):
//   `gh pr merge <branch> --disable-auto`, when its ticket was sent back
//   while it was on its way.
// The JSON fields are gh's documented ones; anything else read is
// `unknown`, never a failure. Merged or not is still git's to say
// (landing.ts). Behind a switch: HESTIA_PR_CHECKS=off leaves it all out
// (the ledger then only learns of a pull request from `ledger pr open`,
// and of merged and live from git); no gh on the host, the same.

export type PrChecks =
  | { state: 'pending' | 'passed' | 'none' | 'unknown' }
  | { state: 'failed'; failed: string[] }
  | { state: 'cancelled'; cancelled: string[] };

export type PrChecksReader = (folder: string, branch: string) => Promise<PrChecks>;

export type { AutoMergeMethod, MergeState } from '../contract/pullRequests.js';

/**
 * A branch's pull request: open, merged or closed, with the commit at its
 * head (and its number, when gh gave one; `autoMerge` null when off,
 * `mergeState` lower case, each only when gh gave it); or none, or can't tell.
 */
export type PullRequestFound =
  | { state: PullRequestState; head: string; number?: number; autoMerge?: { method: AutoMergeMethod } | null; mergeState?: MergeState }
  | { state: 'none' | 'unknown' };

/** Turns a branch's auto-merge off and on again with `method`: done, or the step that failed. */
export type AutoMergeRearmer = (folder: string, branch: string, method: AutoMergeMethod) => Promise<{ ok: true } | { ok: false; step: 'disable' | 'enable' }>;

export type PullRequestFinder = (folder: string, branch: string) => Promise<PullRequestFound>;

/** Runs the named checks of a branch's pull request again (their runs' failed and cancelled jobs): done, or why not. */
export type ChecksRerunner = (folder: string, branch: string, checks: readonly string[]) => Promise<{ ok: true; runs: number } | { ok: false; step: 'read' | 'none' | 'rerun' }>;

/** Turns a branch's auto-merge off: done or not. */
export type AutoMergeDisabler = (folder: string, branch: string) => Promise<{ ok: boolean }>;

const BRANCH = /^[A-Za-z0-9._/-]{1,200}$/;
const PR_STATES: Readonly<Record<string, PullRequestState>> = { OPEN: 'open', MERGED: 'merged', CLOSED: 'closed' };
/** gh's upper-case words for a value of `values`, e.g. MERGE → merge. */
const fromGh = <T extends string>(values: readonly T[]): ReadonlyMap<string, T> => new Map(values.map((value) => [value.toUpperCase(), value]));
const METHODS = fromGh(AUTO_MERGE_METHODS);
const MERGE_STATE_OF = fromGh(MERGE_STATES);
const TIMEOUT_MS = 20_000;
/** A check's run, from its page (`…/actions/runs/<run>/job/<job>`). */
const RUN_OF_LINK = /\/actions\/runs\/(\d{1,20})(?:\/|$)/;

/** Reads one answer of gh's (exported for its tests). */
export function readChecks(stdout: string): PrChecks {
  let rows: unknown;
  try {
    rows = JSON.parse(stdout);
  } catch {
    return { state: 'unknown' };
  }
  if (!Array.isArray(rows)) return { state: 'unknown' };
  if (!rows.length) return { state: 'none' };
  const buckets = rows.map((row) => (row && typeof row === 'object' ? (row as { bucket?: unknown; name?: unknown }) : {}));
  const named = (bucket: string) => buckets.filter((row) => row.bucket === bucket).map((row) => (typeof row.name === 'string' ? row.name : '')).filter(Boolean);
  if (buckets.some((row) => row.bucket === 'fail')) return { state: 'failed', failed: named('fail') };
  if (buckets.some((row) => row.bucket === 'pending')) return { state: 'pending' };
  // Cancelled (and nothing failed or still running): no verdict — run again, never a failure (ADR 0122 D12).
  if (buckets.some((row) => row.bucket === 'cancel')) return { state: 'cancelled', cancelled: named('cancel') };
  return buckets.every((row) => row.bucket === 'pass' || row.bucket === 'skipping') ? { state: 'passed' } : { state: 'unknown' };
}

/** The runs of the checks named in one answer of gh's (`--json name,bucket,link`), each once (exported for its tests). */
export function runsOfChecks(stdout: string, names: readonly string[]): string[] {
  let rows: unknown;
  try {
    rows = JSON.parse(stdout);
  } catch {
    return [];
  }
  if (!Array.isArray(rows)) return [];
  const runs = new Set<string>();
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const { name, link } = row as { name?: unknown; link?: unknown };
    if (typeof name !== 'string' || !names.includes(name) || typeof link !== 'string') continue;
    const run = RUN_OF_LINK.exec(link)?.[1];
    if (run) runs.add(run);
  }
  return [...runs];
}

/** Auto-merge as gh gave it: null when off, its method when on; undefined when not given or not read. */
function readAutoMerge(row: Record<string, unknown>): { method: AutoMergeMethod } | null | undefined {
  if (!('autoMergeRequest' in row)) return undefined;
  const request = row.autoMergeRequest;
  if (request === null) return null;
  const method = request && typeof request === 'object' ? (request as { mergeMethod?: unknown }).mergeMethod : undefined;
  const known = typeof method === 'string' ? METHODS.get(method) : undefined;
  return known ? { method: known } : undefined;
}

/** Reads one answer of `gh pr view --json state,headRefOid,number,autoMergeRequest,mergeStateStatus` (exported for its tests). */
export function readPullRequest(stdout: string): PullRequestFound {
  let row: unknown;
  try {
    row = JSON.parse(stdout);
  } catch {
    return { state: 'unknown' };
  }
  if (!row || typeof row !== 'object') return { state: 'unknown' };
  const { state, headRefOid, number, mergeStateStatus } = row as { state?: unknown; headRefOid?: unknown; number?: unknown; mergeStateStatus?: unknown };
  const known = typeof state === 'string' ? PR_STATES[state] : undefined;
  if (!known || typeof headRefOid !== 'string' || !FULL_COMMIT_SHA.test(headRefOid)) return { state: 'unknown' };
  // Its number, auto-merge and merge state are extra: without them (an odd answer, an older gh) the pull request is still found.
  const autoMerge = readAutoMerge(row as Record<string, unknown>);
  const mergeState = typeof mergeStateStatus === 'string' ? MERGE_STATE_OF.get(mergeStateStatus) : undefined;
  return {
    state: known, head: headRefOid,
    ...(typeof number === 'number' && Number.isInteger(number) && number > 0 ? { number } : {}),
    ...(autoMerge !== undefined ? { autoMerge } : {}),
    ...(mergeState ? { mergeState } : {}),
  };
}

/** gh's environment: the host's, for gh's own login, without the API's login secrets (programs/child-env.ts, Q-T1041). */
const ghEnv = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({ ...childEnv(env), GH_PROMPT_DISABLED: '1', NO_COLOR: '1' });

/** Runs gh in `folder`: its stdout and stderr, and whether it failed (a failure's output as far as it got). */
async function gh(folder: string, args: string[], env: NodeJS.ProcessEnv): Promise<{ failed: boolean; stdout: string; stderr: string }> {
  try {
    return { failed: false, ...await runProgram('gh', args, { cwd: folder, timeoutMs: TIMEOUT_MS, env: ghEnv(env) }) };
  } catch (error) {
    const failure = error as ProgramFailure;
    return { failed: true, stdout: failure.stdout ?? '', stderr: failure.stderr ?? '' };
  }
}

const switchedOff = (env: NodeJS.ProcessEnv) => (env.HESTIA_PR_CHECKS ?? '').toLowerCase() === 'off';

/** Whether the branch has a pull request, and its head. */
function pullRequestFinder(env: NodeJS.ProcessEnv): PullRequestFinder {
  return async (folder, branch) => {
    if (!BRANCH.test(branch) || branch.startsWith('-')) return { state: 'unknown' };
    const { failed, stdout, stderr } = await gh(folder, ['pr', 'view', branch, '--json', 'state,headRefOid,number,autoMergeRequest,mergeStateStatus'], env);
    if (!failed && stdout) return readPullRequest(stdout);
    if (failed && /no pull requests? found/i.test(stderr)) return { state: 'none' };
    return { state: 'unknown' };
  };
}

/** The branch's pull request's checks. */
function prChecksReader(env: NodeJS.ProcessEnv): PrChecksReader {
  return async (folder, branch) => {
    if (!BRANCH.test(branch) || branch.startsWith('-')) return { state: 'unknown' };
    const { failed, stdout, stderr } = await gh(folder, ['pr', 'checks', branch, '--json', 'name,bucket,link'], env);
    // Exit 8: still pending, its JSON printed all the same.
    if (stdout && stdout.trim().startsWith('[')) return readChecks(stdout);
    if (failed && /no pull requests? found/i.test(stderr)) return { state: 'none' };
    return { state: 'unknown' };
  };
}

/** Auto-merge off and on again. */
function autoMergeRearmer(env: NodeJS.ProcessEnv): AutoMergeRearmer {
  const ran = async (folder: string, args: string[]) => !(await gh(folder, args, env)).failed;
  return async (folder, branch, method) => {
    if (!BRANCH.test(branch) || branch.startsWith('-') || !AUTO_MERGE_METHODS.includes(method)) return { ok: false, step: 'disable' };
    if (!await ran(folder, ['pr', 'merge', branch, '--disable-auto'])) return { ok: false, step: 'disable' };
    return await ran(folder, ['pr', 'merge', branch, '--auto', `--${method}`]) ? { ok: true } : { ok: false, step: 'enable' };
  };
}

/** The named checks run again. */
function checksRerunner(env: NodeJS.ProcessEnv): ChecksRerunner {
  return async (folder, branch, checks) => {
    if (!BRANCH.test(branch) || branch.startsWith('-')) return { ok: false, step: 'read' };
    const read = await gh(folder, ['pr', 'checks', branch, '--json', 'name,bucket,link'], env);
    if (!read.stdout.trim().startsWith('[')) return { ok: false, step: 'read' };
    const runs = runsOfChecks(read.stdout, checks);
    if (!runs.length) return { ok: false, step: 'none' };
    for (const run of runs) {
      if ((await gh(folder, ['run', 'rerun', run, '--failed'], env)).failed) return { ok: false, step: 'rerun' };
    }
    return { ok: true, runs: runs.length };
  };
}

/** Auto-merge turned off. */
function autoMergeDisabler(env: NodeJS.ProcessEnv): AutoMergeDisabler {
  return async (folder, branch) => {
    if (!BRANCH.test(branch) || branch.startsWith('-')) return { ok: false };
    return { ok: !(await gh(folder, ['pr', 'merge', branch, '--disable-auto'], env)).failed };
  };
}

/** The forge's CLI (gh) behind one adapter (ADR 0088): a branch's pull request, its checks and auto-merge. */
export type ForgeAdapter = {
  checks: PrChecksReader;
  find: PullRequestFinder;
  rearm: AutoMergeRearmer;
  rerun: ChecksRerunner;
  disableAuto: AutoMergeDisabler;
};

/** The adapter, or null when switched off (HESTIA_PR_CHECKS=off). */
export function forgeAdapter(env: NodeJS.ProcessEnv = process.env): ForgeAdapter | null {
  if (switchedOff(env)) return null;
  return {
    checks: prChecksReader(env), find: pullRequestFinder(env), rearm: autoMergeRearmer(env),
    rerun: checksRerunner(env), disableAuto: autoMergeDisabler(env),
  };
}
