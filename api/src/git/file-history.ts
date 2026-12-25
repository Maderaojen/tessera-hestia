import type { RepoFileHistoryPage } from '../contract/repo.js';
import type { RepoInfo } from './repo-reader.js';
import { BadCursorError } from './repo-history.js';
import { git } from './run.js';

// One file's history (docs/plans/desktop-file-viewer.md 第 2 步, the file
// card's 歷史): the commits from HEAD that changed it, newest first,
// following it across renames (`git log --follow`), a page at a time —
// and where it was in each (a rename's older name), for showing that
// commit's change to it. Only reads git; never a fetch.

export const FILE_HISTORY_PAGE_DEFAULT = 50;
export const FILE_HISTORY_PAGE_MAX = 200;

// Each commit: a record separator, the summary's fields, then (--name-only -z) the path.
const FORMAT = '%x1e%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%s';

type Cursor = { skip: number; head: string };

function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString('base64url');
}

function decodeCursor(text: string): Cursor {
  try {
    const value = JSON.parse(Buffer.from(text, 'base64url').toString('utf8')) as Partial<Cursor>;
    if (Number.isSafeInteger(value.skip) && (value.skip ?? -1) >= 0 && typeof value.head === 'string') return { skip: value.skip!, head: value.head };
  } catch {
    // Falls through to the error below.
  }
  throw new BadCursorError('not a cursor');
}

/** `git log --follow -z --name-only --format=FORMAT` read back; paths relative to the root (`prefix` off), null outside it. */
export function parseFileHistory(stdout: string, prefix: string): RepoFileHistoryPage['commits'] {
  return stdout.split('\x1e').filter((record) => record.trim()).map((record) => {
    const [header = '', named = ''] = record.split('\0');
    const fields = header.split('\x1f');
    const where = named.replace(/^\n/, '');
    return {
      sha: fields[0] ?? '',
      parents: fields[1] ? fields[1].split(' ').filter(Boolean) : [],
      authorName: fields[2] ?? '',
      authorEmail: fields[3] ?? '',
      authoredAt: new Date(Number(fields[4]) * 1000).toISOString(),
      subject: fields[5] ?? '',
      path: where === '' ? null : where.startsWith(prefix) ? where.slice(prefix.length) : null,
    };
  });
}

/**
 * A page of `relative`'s history (relative to the root, already fenced),
 * from HEAD as it is now; `cursor` from the page before (null: the first).
 * A cursor from before HEAD moved starts over (`restarted`).
 */
export async function readFileHistory(rootReal: string, info: RepoInfo, relative: string, cursor: string | null, limit: number): Promise<RepoFileHistoryPage> {
  const head = (await git(rootReal, ['rev-parse', '--verify', '--quiet', 'HEAD'], { okExitCodes: [1] })).trim();
  if (!head) return { commits: [], nextCursor: null, restarted: false };
  let skip = 0;
  let restarted = false;
  if (cursor !== null) {
    const decoded = decodeCursor(cursor);
    if (decoded.head === head) skip = decoded.skip;
    else restarted = true;
  }
  const out = await git(rootReal, ['log', '--follow', '-z', '--name-only', `--format=${FORMAT}`, `--skip=${skip}`, '-n', String(limit + 1), head, '--', relative]);
  const commits = parseFileHistory(out, info.prefix);
  return {
    commits: commits.slice(0, limit),
    nextCursor: commits.length > limit ? encodeCursor({ skip: skip + limit, head }) : null,
    restarted,
  };
}
