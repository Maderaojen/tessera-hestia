import { copyFile, lstat, mkdtemp, rm, stat, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { git } from '../git/run.js';
import { TURN_CHANGES_TUNING } from './tuning.js';

// A checkout's work tree as a commit, without touching it: the files git
// would add (tracked and untracked, ignored ones left out) staged into a
// temporary copy of the checkout's index, written as a tree, wrapped in a
// commit whose parent is HEAD. What `git stash create` does, plus the
// untracked files, and the real index and work tree are never written.
// Copying the index (not reading HEAD's tree into an empty one) keeps its
// cached file stats, so only changed files are read again. Untracked files
// over a size (tuning.ts) are left out, so big media dropped in a checkout
// don't pile up in the repo's objects with every turn.
//
// A turn's snapshot is kept under refs/hestia/turns/<conversation>/<n>
// (refs are shared by all worktrees of a repo); its subject line says which
// conversation, which turn, when, and which checkout it was taken of.

export const TURN_REF_PREFIX = 'refs/hestia/turns/';
const SUBJECT = 'hestia turn snapshot';
const IDENTITY = ['-c', 'user.name=Hestia', '-c', 'user.email=hestia@localhost'];
// Conversation ids are UUIDs (registry/index.ts); anything else never names a ref.
const CONVERSATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type TurnSnapshot = {
  ref: string;
  sha: string;
  conversationId: string;
  turn: number;
  at: string;
  messageAt: string | null;
  // The checkout's top folder it was taken of.
  checkout: string;
  // HEAD as it was taken (the commit's parent); null on an unborn branch.
  head: string | null;
};

async function headOf(top: string): Promise<string | null> {
  return (await git(top, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], { okExitCodes: [1, 128] })).trim() || null;
}

/** The work tree's tree object, staged into a throwaway index; and HEAD. */
async function workTree(top: string): Promise<{ tree: string; head: string | null }> {
  const head = await headOf(top);
  const realIndex = path.resolve(top, (await git(top, ['rev-parse', '--git-path', 'index'])).trim());
  const dir = await mkdtemp(path.join(tmpdir(), 'hestia-snapshot-'));
  const indexFile = path.join(dir, 'index');
  try {
    try {
      await copyFile(realIndex, indexFile);
      // The copy keeps the index's mtime: git re-reads an entry whose cached mtime is no older than its
      // index file's (a file changed in the tick the index was written), and a copy written now would
      // make it trust those stats instead (2026-12-08: an edit of the same size went unseen on Linux).
      const written = await stat(realIndex);
      await utimes(indexFile, written.atime, written.mtime);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      // A repo with nothing staged yet has no index: start from HEAD's tree.
      if (head) await git(top, ['read-tree', head], { indexFile });
    }
    const big = await bigUntracked(top, indexFile);
    // Pathspec magic (`exclude`) needs git's literal-pathspecs default off;
    // `literal` keeps a file name with * or : from being read as a pattern.
    // The pathspecs go on stdin: a folder of many big files stays one command.
    const timeoutMs = TURN_CHANGES_TUNING.snapshotTimeoutMs;
    if (big.length === 0) await git(top, ['add', '--all'], { indexFile, timeoutMs });
    else {
      const input = ['.', ...big.map((file) => `:(exclude,literal)${file}`)].map((spec) => `${spec}\0`).join('');
      await git(top, ['add', '--all', '--pathspec-from-file=-', '--pathspec-file-nul'], { indexFile, timeoutMs, input, literalPathspecs: false });
    }
    const tree = (await git(top, ['write-tree'], { indexFile })).trim();
    return { tree, head };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Untracked, not ignored files over the size limit, relative to `top`. */
async function bigUntracked(top: string, indexFile: string): Promise<string[]> {
  const out = await git(top, ['ls-files', '--others', '--exclude-standard', '-z'], { indexFile, timeoutMs: TURN_CHANGES_TUNING.snapshotTimeoutMs });
  const big: string[] = [];
  for (const file of out.split('\0')) {
    if (!file) continue;
    const stat = await lstat(path.join(top, file)).catch(() => null);
    if (stat?.isFile() && stat.size > TURN_CHANGES_TUNING.snapshotMaxUntrackedBytes) big.push(file);
  }
  return big;
}

export async function commitTree(top: string, tree: string, head: string | null, subject: string): Promise<string> {
  return (await git(top, [...IDENTITY, 'commit-tree', '--no-gpg-sign', ...(head ? ['-p', head] : []), '-m', subject, tree])).trim();
}

/**
 * The work tree now as a commit: HEAD itself when nothing differs from it,
 * else a commit (on no branch, unreferenced) of what is there. `top` is the
 * checkout's top folder.
 */
export async function snapshotNow(top: string): Promise<string> {
  const { tree, head } = await workTree(top);
  if (head && (await git(top, ['rev-parse', `${head}^{tree}`])).trim() === tree) return head;
  return commitTree(top, tree, head, SUBJECT);
}

function subjectOf(meta: { conversationId: string; turn: number; at: string; messageAt: string | null; checkout: string }): string {
  return `${SUBJECT} conversation=${meta.conversationId} turn=${meta.turn} at=${meta.at} message-at=${meta.messageAt ?? '-'} checkout=${encodeURIComponent(meta.checkout)}`;
}

function parseSubject(subject: string): Omit<TurnSnapshot, 'ref' | 'sha' | 'head'> | null {
  if (!subject.startsWith(`${SUBJECT} `)) return null;
  const fields = new Map(subject.slice(SUBJECT.length + 1).split(' ').map((part) => {
    const at = part.indexOf('=');
    return [part.slice(0, at), part.slice(at + 1)] as const;
  }));
  const turn = Number(fields.get('turn'));
  const conversationId = fields.get('conversation') ?? '';
  const at = fields.get('at') ?? '';
  const checkout = fields.get('checkout');
  if (!CONVERSATION_ID.test(conversationId) || !Number.isInteger(turn) || turn < 1 || Number.isNaN(Date.parse(at)) || !checkout) return null;
  const messageAt = fields.get('message-at');
  let folder: string;
  try {
    folder = decodeURIComponent(checkout);
  } catch {
    return null;
  }
  return { conversationId, turn, at, messageAt: messageAt && messageAt !== '-' ? messageAt : null, checkout: folder };
}

/** The repo's turn snapshots (one conversation's, or all), by conversation and turn. */
export async function listTurnSnapshots(top: string, conversationId?: string): Promise<TurnSnapshot[]> {
  if (conversationId !== undefined && !CONVERSATION_ID.test(conversationId)) return [];
  const prefix = conversationId ? `${TURN_REF_PREFIX}${conversationId}/` : TURN_REF_PREFIX;
  const out = await git(top, ['for-each-ref', '--format=%(refname)%00%(objectname)%00%(parent)%00%(contents:subject)', prefix]);
  const snapshots: TurnSnapshot[] = [];
  for (const line of out.split('\n')) {
    const [ref, sha, parent, subject] = line.split('\0');
    if (!ref || !sha || subject === undefined) continue;
    const meta = parseSubject(subject);
    // A ref that doesn't say what it is was not written here: left alone.
    if (meta && ref === `${TURN_REF_PREFIX}${meta.conversationId}/${meta.turn}`) snapshots.push({ ref, sha, head: parent?.split(' ')[0] || null, ...meta });
  }
  return snapshots.sort((a, b) => a.conversationId.localeCompare(b.conversationId) || a.turn - b.turn);
}

/**
 * Takes the snapshot of a turn starting now in `top`'s checkout and keeps
 * it as the conversation's next turn; then prunes the repo's old ones.
 * Null when `top` isn't in a git work tree. A commit is written even when
 * nothing differs from HEAD (its tree is HEAD's), to carry what it is.
 */
export async function recordTurnSnapshot(top: string, conversationId: string, messageAt: string | null, now = new Date()): Promise<TurnSnapshot | null> {
  if (!CONVERSATION_ID.test(conversationId)) return null;
  const known = await listTurnSnapshots(top, conversationId);
  const turn = (known.at(-1)?.turn ?? 0) + 1;
  const { tree, head } = await workTree(top);
  const meta = { conversationId, turn, at: now.toISOString(), messageAt, checkout: top };
  const sha = await commitTree(top, tree, head, subjectOf(meta));
  const ref = `${TURN_REF_PREFIX}${conversationId}/${turn}`;
  // Created only: a turn already there (two starts at once) is never moved.
  await git(top, ['update-ref', '--no-deref', ref, sha, '']);
  await pruneTurnSnapshots(top, now.getTime());
  return { ref, sha, head, ...meta };
}

/**
 * Removes the repo's turn snapshots taken more than the retention ago,
 * except each conversation's latest (so its turns go on counting from
 * there). Answers how many were removed.
 */
export async function pruneTurnSnapshots(top: string, nowMs = Date.now()): Promise<number> {
  const all = await listTurnSnapshots(top);
  const latest = new Map<string, number>();
  for (const snapshot of all) latest.set(snapshot.conversationId, Math.max(latest.get(snapshot.conversationId) ?? 0, snapshot.turn));
  const cutoff = nowMs - TURN_CHANGES_TUNING.retentionDays * 24 * 60 * 60 * 1000;
  const old = all.filter((snapshot) => Date.parse(snapshot.at) < cutoff && snapshot.turn !== latest.get(snapshot.conversationId));
  if (old.length === 0) return 0;
  await git(top, ['update-ref', '--stdin'], { input: old.map((snapshot) => `delete ${snapshot.ref} ${snapshot.sha}\n`).join('') });
  return old.length;
}
