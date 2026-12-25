import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { git } from '../git/run.js';
import { commitTree } from './snapshots.js';
import { TURN_CHANGES_TUNING } from './tuning.js';

// What HEAD took in from elsewhere during a turn, taken out of the turn's
// changes (工單 cdded14f53c0, 2026-12-10: the host's auto deploy ran
// `git merge --ff-only <fetched sha>` in the checkout mid-turn, and a turn
// that only answered "hi" said 這一輪改了 5 個檔案).
//
// A turn is two work-tree snapshots; between them HEAD may have moved. The
// checkout's own HEAD reflog (per worktree: `git rev-parse --git-path
// logs/HEAD`) says how, each move with its action:
//   - written by the turn, counted: commit (also amend, initial, merge),
//     cherry-pick, revert, am, a merge of a local branch, and anything not
//     named below (as before this change, a move we can't place counts);
//   - brought in, not counted: pull (any kind), a merge of something not a
//     local branch (a fetched sha, origin/main: what a deploy's fast-forward does),
//     reset, rebase, checkout/switch.
// Rebase sits with the brought-in ones on purpose: replaying commits onto
// fetched ones adds the fetched ones; the replayed commits were either
// there before the turn (not its changes) or written in it (already in the
// HEAD the rebase started from, so still counted, see below).
//
// Consecutive brought-in moves are one run, from the HEAD before the first
// to the HEAD after the last. Each run's change is laid onto the turn's
// starting snapshot with a three-way merge (base: the run's start, ours:
// the snapshot, theirs: the run's end), and the turn compares against that
// instead. A three-way merge carries over only what the run changed against
// where it started: a commit the turn wrote before the run is in both ends
// and so stays counted, a squash or rebase of older commits changes no file,
// a reset that throws a turn's commit away takes nothing from the start.
// A run that won't merge cleanly (a reset or a checkout that threw away the
// turn's edit on a line the run changed too) has the files it changed (the
// run's range, from..to) taken from its end instead (theirs, those files
// only): its other files stay out of the turn as a clean run's do, and the
// turn's own edits to the rest still count (Q-T1352: before, the whole run
// was counted). It is logged once per run (turn_outside_move_conflict), not
// at every read of the scopes.

const ZERO = /^0+$/;
const OUTSIDE_ACTION = /^(pull|reset|rebase|checkout|switch)\b/;

export type HeadMove = { from: string; to: string; atSeconds: number; message: string };

/** The checkout's HEAD reflog, oldest first. None when there is none. */
async function readHeadMoves(top: string): Promise<HeadMove[]> {
  const file = path.resolve(top, (await git(top, ['rev-parse', '--git-path', 'logs/HEAD'])).trim());
  const text = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  const moves: HeadMove[] = [];
  // "<old> <new> <name> <<email>> <seconds> <zone>\t<message>"
  for (const line of text.split('\n')) {
    const match = /^([0-9a-f]+) ([0-9a-f]+) .*> (\d+) [+-]\d{4}\t?(.*)$/.exec(line);
    if (match) moves.push({ from: match[1]!, to: match[2]!, atSeconds: Number(match[3]), message: match[4]! });
  }
  return moves;
}

async function localBranches(top: string): Promise<Set<string>> {
  const out = await git(top, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/']);
  return new Set(out.split('\n').filter(Boolean));
}

function broughtIn(message: string, branches: Set<string>): boolean {
  const action = message.split(':', 1)[0]!;
  if (OUTSIDE_ACTION.test(action)) return true;
  const merged = /^merge (.+)$/.exec(action);
  return !!merged && !branches.has(merged[1]!);
}

export type TurnWindow = {
  // HEAD as the turn started (the snapshot's parent) and as it ended.
  startHead: string | null;
  endHead: string | null;
  startMs: number;
  endMs: number;
};

/**
 * The runs of brought-in moves in a turn: the reflog's entries in its time
 * (a second's grain), from the one leaving the turn's starting HEAD to the
 * last arriving at its ending HEAD. None when that chain isn't there.
 */
export function outsideRuns(moves: HeadMove[], window: TurnWindow, branches: Set<string>): Array<{ from: string; to: string }> {
  const from = Math.floor(window.startMs / 1000);
  const to = Math.ceil(window.endMs / 1000);
  const inTime = moves.filter((move) => move.atSeconds >= from && move.atSeconds <= to);
  const same = (sha: string, head: string | null) => (head === null ? ZERO.test(sha) : sha === head);
  const first = inTime.findIndex((move) => same(move.from, window.startHead));
  if (first === -1) return [];
  let last = -1;
  for (let index = inTime.length - 1; index >= first; index -= 1) {
    if (same(inTime[index]!.to, window.endHead)) { last = index; break; }
  }
  const runs: Array<{ from: string; to: string }> = [];
  let open: { from: string; to: string } | null = null;
  for (const move of inTime.slice(first, last + 1)) {
    if (!broughtIn(move.message, branches)) { open = null; continue; }
    if (open) open.to = move.to;
    else runs.push(open = { from: move.from, to: move.to });
  }
  // From an unborn HEAD there is nothing to merge against: left counted.
  return runs.filter((run) => !ZERO.test(run.from) && run.from !== run.to);
}

const baseCache = new Map<string, string>();
// The runs already logged as not merging (one line each, however often the scopes are read).
const loggedConflicts = new Set<string>();

/** `base` with the files `run` changed (from..to) as they are at its end: a commit. */
async function withRunFiles(top: string, base: string, run: { from: string; to: string }): Promise<string> {
  // ":<old mode> <new mode> <old sha> <new sha> <status>\0<path>\0", renames as a delete and an add.
  const raw = (await git(top, ['diff-tree', '-r', '-z', '--no-renames', run.from, run.to])).split('\0');
  const entries: string[] = [];
  for (let index = 0; index + 1 < raw.length; index += 2) {
    const [, , mode, , sha, status] = /^:(\d+) (\d+) ([0-9a-f]+) ([0-9a-f]+) (\w)/.exec(raw[index]!) ?? [];
    const file = raw[index + 1]!;
    if (!status || !file) continue;
    // update-index --index-info: mode 0 takes the path out.
    entries.push(status === 'D' ? `0 ${'0'.repeat(sha!.length)}\t${file}` : `${mode} ${sha}\t${file}`);
  }
  const dir = await mkdtemp(path.join(tmpdir(), 'hestia-turn-outside-'));
  const indexFile = path.join(dir, 'index');
  try {
    await git(top, ['read-tree', base], { indexFile });
    if (entries.length) await git(top, ['update-index', '--index-info'], { indexFile, input: `${entries.join('\n')}\n` });
    const tree = (await git(top, ['write-tree'], { indexFile })).trim();
    if (tree === (await git(top, ['rev-parse', `${base}^{tree}`])).trim()) return base;
    return commitTree(top, tree, base, 'hestia turn start without outside moves (files of a run that did not merge)');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * The turn's starting snapshot with the runs' changes laid on it: what to
 * compare the turn's end with. The snapshot itself when there are none.
 */
export async function startWithout(top: string, start: string, runs: Array<{ from: string; to: string }>): Promise<string> {
  if (runs.length === 0) return start;
  const key = `${top}\0${start}\0${runs.map((run) => `${run.from}:${run.to}`).join(',')}`;
  const cached = baseCache.get(key);
  if (cached) return cached;
  let base = start;
  for (const run of runs) {
    // Exit 1 is a conflict: the tree, then a line per conflicted file. The run stays counted.
    const [tree, ...conflicted] = (await git(top, ['merge-tree', '--write-tree', '--no-messages', `--merge-base=${run.from}`, base, run.to], { okExitCodes: [1] })).split('\n').filter(Boolean);
    if (!tree || conflicted.length > 0) {
      const which = `${top}\0${run.from}:${run.to}`;
      if (!loggedConflicts.has(which)) {
        loggedConflicts.add(which);
        if (loggedConflicts.size > TURN_CHANGES_TUNING.outsideBaseCacheEntries) loggedConflicts.delete(loggedConflicts.values().next().value!);
        console.error(`[turn-changes] turn_outside_move_conflict from=${run.from} to=${run.to}: its files taken from its end`);
      }
      base = await withRunFiles(top, base, run);
      continue;
    }
    if (tree === (await git(top, ['rev-parse', `${base}^{tree}`])).trim()) continue;
    base = await commitTree(top, tree, base, 'hestia turn start without outside moves');
  }
  baseCache.set(key, base);
  for (const old of baseCache.keys()) {
    if (baseCache.size <= TURN_CHANGES_TUNING.outsideBaseCacheEntries) break;
    baseCache.delete(old);
  }
  return base;
}

/** What one read of the scopes needs once: the reflog and the local branches. */
export async function headHistory(top: string): Promise<{ moves: HeadMove[]; branches: Set<string> }> {
  const [moves, branches] = await Promise.all([readHeadMoves(top), localBranches(top)]);
  return { moves, branches };
}
