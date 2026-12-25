// Hestia's archive of each conversation's turns, as it is read back: one
// JSON row a turn (dialogue/store.ts writes them), whichever host wrote it
// and whenever (docs/specs/peer-dialogue.md 「後端怎麼讀」). The one parser
// of a row, of the oldest files' names and of one turn kept in two records;
// the store's read-back, the reconciliation, the archive reader
// (dialogue/archive.ts) and the lineage's history tools all use it. Pure.
//
// Rows by version:
//   1  the turn and where it was said (sessionId, conversationId, tmuxName,
//      cwd, provider); the oldest have no conversationId either.
//   2  also `archiveVersion` and the identity: host, projectId,
//      providerSessionId, runtimeId, launchProfileId, transcriptFile.
// A file can hold both: a row is only rewritten when its turn changes.

import type { Turn } from './sessions.js';

/** The rows' own version, written in each row since version 2. */
export const ARCHIVE_VERSION = 2;

/** The tmux prefix of the oldest records (before Hestia had its name): `fabrica-<session id>`. */
export const LEGACY_TMUX_PREFIX = 'fabrica-';

/** A row as read: its turn and, when written, where it was said. */
export type ArchiveRow = Turn & {
  archiveVersion?: number;
  sessionId?: string;
  conversationId?: string;
  tmuxName?: string;
  cwd?: string;
  provider?: string;
  host?: string;
  projectId?: string | null;
  providerSessionId?: string | null;
  runtimeId?: string | null;
  launchProfileId?: string | null;
  transcriptFile?: string | null;
};

export type ArchiveLine =
  | { ok: true; row: Record<string, unknown> }
  | { ok: false; problem: 'malformed_json' | 'not_object' };

/** One line as JSON: an object, or why it isn't one. Nothing about its fields. */
export function parseArchiveLine(line: string): ArchiveLine {
  let value: unknown;
  try { value = JSON.parse(line); } catch { return { ok: false, problem: 'malformed_json' }; }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, problem: 'not_object' };
  return { ok: true, row: value as Record<string, unknown> };
}

const isText = (value: unknown): value is string => typeof value === 'string';
const isMessage = (value: unknown): value is { text: string } => !!value && typeof value === 'object' && isText((value as { text?: unknown }).text);

/** A line as a row with a whole turn (an index, the user's words, the reply); null when it isn't one. */
export function parseArchiveRow(line: string): ArchiveRow | null {
  const read = parseArchiveLine(line);
  if (!read.ok) return null;
  const row = read.row;
  if (!Number.isInteger(row.index) || !isMessage(row.user) || !isMessage(row.assistant)) return null;
  if (row.followUps !== undefined && !(Array.isArray(row.followUps) && row.followUps.every(isMessage))) return null;
  return row as ArchiveRow;
}

/** A file's rows; blank lines skipped, every other line that isn't a row counted. */
export function parseArchiveText(text: string): { rows: ArchiveRow[]; malformed: number } {
  const rows: ArchiveRow[] = [];
  let malformed = 0;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const row = parseArchiveRow(line);
    if (row) rows.push(row);
    else malformed += 1;
  }
  return { rows, malformed };
}

/** The rows' turns, by index (a later row of the same index wins), without where they were said. */
export function archiveTurns(rows: readonly ArchiveRow[]): Turn[] {
  const byIndex = new Map<number, Turn>();
  for (const { index, user, followUps, assistant } of rows) byIndex.set(index, { index, user, ...(followUps ? { followUps } : {}), assistant });
  return [...byIndex.values()].sort((a, b) => a.index - b.index);
}

/** A file's or folder's name without the oldest records' prefix: `fabrica-<id>` → `<id>`. */
export function withoutLegacyPrefix(name: string): string {
  return name.startsWith(LEGACY_TMUX_PREFIX) ? name.slice(LEGACY_TMUX_PREFIX.length) : name;
}

/** What makes two turns the same one in two records: when the user spoke, and the words. */
export const turnPrint = (turn: Pick<Turn, 'user'>): string => `${turn.user.at ?? ''}\u0000${turn.user.text}`;

/**
 * Each turn once across records (the same conversation archived on two
 * hosts, or carried into a new id): the record whose first turn is the
 * oldest keeps it. Records left with no turn are dropped; `dropped` counts
 * the turns left out. The records come back oldest first.
 */
export function dedupeTurnsAcrossRecords<R extends { turns: Turn[] }>(records: readonly R[]): { records: R[]; dropped: number } {
  const firstAt = (record: R) => record.turns[0]?.user.at ?? '';
  const sorted = [...records].sort((a, b) => (firstAt(a) < firstAt(b) ? -1 : firstAt(a) > firstAt(b) ? 1 : 0));
  const seen = new Set<string>();
  let dropped = 0;
  const kept: R[] = [];
  for (const record of sorted) {
    const turns = record.turns.filter((turn) => {
      const print = turnPrint(turn);
      if (seen.has(print)) return false;
      seen.add(print);
      return true;
    });
    dropped += record.turns.length - turns.length;
    if (turns.length) kept.push({ ...record, turns });
  }
  return { records: kept, dropped };
}
