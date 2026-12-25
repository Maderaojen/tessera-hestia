import { realpath } from 'node:fs/promises';
import type { RepoChangeScope, RepoChangeScopes, RepoTurnScope } from '../contract/repo.js';
import { branchBase } from '../git/landing.js';
import { readCompare, type RepoInfo } from '../git/repo-reader.js';
import { currentBranch, headCommit } from '../git/worktree.js';
import { headHistory, outsideRuns, startWithout } from './outside.js';
import { listTurnSnapshots, snapshotNow, type TurnSnapshot } from './snapshots.js';
import { TURN_CHANGES_TUNING } from './tuning.js';

// The scopes of one conversation's changes in a checkout (contract
// RepoChangeScopes): each turn, the whole conversation, the branch against
// the default one. Every scope is two commits; their files and diffs are
// read with the git view's compare and diff (range=direct). What two
// commits changed never changes, so each pair's counts are kept (up to
// tuning.ts's number): opening the menu again compares only the pairs that
// end at the work tree now, not every turn of the conversation.
// What HEAD took in from elsewhere in a scope's time (a pull, the host's
// auto deploy) is laid on its start first (outside.ts), so only the
// checkout's own changes count: its edits and the commits it wrote.

const scopeCache = new Map<string, RepoChangeScope>();

async function scopeOf(cwd: string, info: RepoInfo, base: string, head: string): Promise<RepoChangeScope> {
  const key = `${cwd}\0${info.prefix}\0${base}\0${head}`;
  const cached = scopeCache.get(key);
  if (cached) return cached;
  const scope = await countScope(cwd, info, base, head);
  scopeCache.set(key, scope);
  // Oldest first out: a Map keeps insertion order.
  for (const old of scopeCache.keys()) {
    if (scopeCache.size <= TURN_CHANGES_TUNING.scopeCacheEntries) break;
    scopeCache.delete(old);
  }
  return scope;
}

async function countScope(cwd: string, info: RepoInfo, base: string, head: string): Promise<RepoChangeScope> {
  const compared = await readCompare(cwd, info, base, head, 'direct');
  let additions: number | null = 0;
  let deletions: number | null = 0;
  for (const file of compared.files) {
    additions = additions === null || file.additions === null ? null : additions + file.additions;
    deletions = deletions === null || file.deletions === null ? null : deletions + file.deletions;
  }
  return { base, head, files: compared.files.length, additions, deletions };
}

/** `cwd` is the root's realpath, `root` the root as the client named it. */
export async function readChangeScopes(cwd: string, info: RepoInfo, root: string, conversationId: string): Promise<RepoChangeScopes> {
  const top = info.toplevel;
  const [now, history] = await Promise.all([snapshotNow(top), headHistory(top)]);
  const nowMs = Date.now();
  const nowHead = await headCommit(top);
  // The snapshot `start` with HEAD's brought-in moves until `end` laid on it.
  const startOf = (start: TurnSnapshot, end: { head: string | null; ms: number }) =>
    startWithout(top, start.sha, outsideRuns(history.moves, { startHead: start.head, endHead: end.head, startMs: Date.parse(start.at), endMs: end.ms }, history.branches));
  const realTop = await realpath(top).catch(() => top);
  // Only the turns taken of this checkout: another worktree's are another tree.
  const snapshots = [];
  for (const snapshot of await listTurnSnapshots(top, conversationId)) {
    const checkout = await realpath(snapshot.checkout).catch(() => snapshot.checkout);
    if (checkout === realTop) snapshots.push(snapshot);
  }
  const listed = snapshots.slice(-TURN_CHANGES_TUNING.turnsListed);
  const turns: RepoTurnScope[] = await Promise.all(listed.map(async (snapshot, index) => {
    const next = listed[index + 1];
    const base = await startOf(snapshot, next ? { head: next.head, ms: Date.parse(next.at) } : { head: nowHead, ms: nowMs });
    return { ...await scopeOf(cwd, info, base, next?.sha ?? now),
    turn: snapshot.turn,
    at: snapshot.at,
    messageAt: snapshot.messageAt };
  }));
  const first = snapshots[0];
  const conversation = first
    ? { ...await scopeOf(cwd, info, await startOf(first, { head: nowHead, ms: nowMs }), now), sinceTurn: first.turn, since: first.at }
    : null;
  return {
    root,
    conversationId,
    now,
    turns,
    turnsTruncated: snapshots.length > listed.length,
    conversation,
    branch: await branchScope(cwd, info),
  };
}

// The branch against where it left the default one: what its pull request merges.
async function branchScope(cwd: string, info: RepoInfo): Promise<RepoChangeScopes['branch']> {
  const [name, head] = await Promise.all([currentBranch(cwd), headCommit(cwd)]);
  if (!name || !head) return null;
  const fork = await branchBase(cwd, head);
  if (!fork || fork.branch === name) return null;
  return { ...await scopeOf(cwd, info, fork.mergeBase, head), name, against: fork.branch, againstRef: fork.ref.replace(/^refs\/(heads|remotes)\//, '') };
}
