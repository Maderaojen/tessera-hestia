// One-time migration (version 1): stored turns whose numbers went back or
// repeat — stored before selectNewTurns numbered on from the last stored
// turn (2026-12-04, Agy compacting a long conversation) — are numbered in
// order, and their archive written again from the registry (the archive
// keeps one line per number, so a repeated number had replaced an earlier
// turn's line there).
//
// Before anything is rewritten, registry.json and every archive about to
// change are copied to STATE_DIR/backups/turn-numbers-v<version>-<time>/
// (archives under dialogue/, at their path below DIALOGUE_ROOT;
// archive-backup.ts). A
// conversation whose rewrite fails gets its archive back from that copy and
// is tried again at the next start; once every conversation is in order the
// version is recorded in STATE_DIR/turn-numbers-migration.json and the
// migration doesn't run again.
//
// Temporary: remove this file, its call in main.ts and its test once every
// host has run it (docs/internal/watch-list.md W54).
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { writeFileAtomic } from '@maderaojen/json-file-store';
import { REGISTRY_PATH, STATE_DIR } from '../config.js';
import { dialogueFile, upsertTurns } from '../dialogue/store.js';
import * as registry from '../registry/index.js';
import { backUpArchives, backupDir, restoreArchive } from '../dialogue/archive-backup.js';
import { turnsInOrder } from './turns.js';

export const TURN_NUMBERS_MIGRATION_VERSION = 1;

const markerPath = () => path.join(STATE_DIR, 'turn-numbers-migration.json');

async function doneVersion(): Promise<number> {
  const text = await readFile(markerPath(), 'utf-8').catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return null;
    throw err;
  });
  if (text === null) return 0;
  try {
    const version = (JSON.parse(text) as { version?: unknown }).version;
    return typeof version === 'number' ? version : 0;
  } catch {
    // A broken record runs it again: in-order turns are left alone.
    return 0;
  }
}

export type TurnNumbersMigration = { ran: boolean; conversations: number; failed: number; backup: string | null };

export async function migrateTurnNumbers(now: () => Date = () => new Date()): Promise<TurnNumbersMigration> {
  if (await doneVersion() >= TURN_NUMBERS_MIGRATION_VERSION) return { ran: false, conversations: 0, failed: 0, backup: null };
  const work = (await registry.listAllSessions()).flatMap((session) => (session.conversations ?? []).flatMap((conversation) => {
    const ordered = turnsInOrder(conversation.turns);
    return ordered ? [{ session, conversation, ordered }] : [];
  }));
  let backup: string | null = null;
  let failed = 0;
  if (work.length > 0) {
    backup = backupDir(`turn-numbers-v${TURN_NUMBERS_MIGRATION_VERSION}`, now());
    // Nothing is rewritten unless the whole backup is in place.
    try {
      await backUpArchives(backup, work.map(({ session, conversation }) => dialogueFile(session, conversation)), [REGISTRY_PATH]);
    } catch (err) {
      console.error(`[turns] turn_numbers_backup_failed: nothing rewritten, tried again at the next start backup=${backup}`, err);
      return { ran: true, conversations: 0, failed: work.length, backup };
    }
    for (const { session, conversation, ordered } of work) {
      try {
        await upsertTurns(session, conversation, ordered);
        await registry.updateConversation(session.id, conversation.id, { turns: ordered });
        console.warn(`[turns] turn_numbers_reordered session=${session.id} conversation=${conversation.id} turns=${ordered.length}`);
      } catch (err) {
        failed += 1;
        // The archive may already be rewritten when the registry write fails.
        const restored = await restoreArchive(backup, dialogueFile(session, conversation)).catch(() => false);
        console.error(`[turns] turn_numbers_migration_failed session=${session.id} conversation=${conversation.id} archive_restored=${restored} backup=${backup}`, err);
      }
    }
  }
  if (failed === 0) {
    await mkdir(STATE_DIR, { recursive: true, mode: 0o700 });
    await writeFileAtomic(markerPath(), `${JSON.stringify({ version: TURN_NUMBERS_MIGRATION_VERSION, at: now().toISOString(), conversations: work.length, backup })}\n`, { mode: 0o600 });
  }
  return { ran: true, conversations: work.length - failed, failed, backup };
}
