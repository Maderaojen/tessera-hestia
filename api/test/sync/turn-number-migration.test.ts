import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ManagedSession, Turn } from '../../src/records/types.js';
import { at, backupFiles, sessionWith, storedTurnsHome } from '../support/stored-conversation.js';

// At startup, once: a conversation stored with numbers that went back or
// repeat (before new turns were numbered on from the last stored one) is
// numbered in order, and its archive, where a repeated number had replaced
// an earlier turn's line, is written again from the registry — after the
// registry and the archive are backed up.
const registry = vi.hoisted(() => ({
  sessions: [] as ManagedSession[],
  updates: [] as { id: string; conversationId: string; patch: { turns: Turn[] } }[],
  failUpdate: false,
}));
vi.mock('../../src/registry/index.js', () => ({
  listAllSessions: async () => registry.sessions,
  updateConversation: async (id: string, conversationId: string, patch: { turns: Turn[] }) => {
    if (registry.failUpdate) throw new Error('disk full');
    registry.updates.push({ id, conversationId, patch });
  },
}));

const turn = (index: number, hour: number, text: string): Turn => ({ index, user: { text, at: at(hour) }, assistant: { text: `re ${text}`, at: at(hour) } });

const dirs = storedTurnsHome('turn-number-migration-');
beforeEach(() => {
  vi.resetModules();
  registry.sessions = [];
  registry.updates = [];
  registry.failUpdate = false;
});

// The conversation these tests store: a Gemini one (its transcript a .db).
const geminiWith = (turns: Turn[]) => sessionWith(turns, { provider: 'gemini', file: '/tmp/x.db' });

const later = turn(2, 4, 'four (numbered 2 by the shrunk transcript)');
const first = [turn(1, 1, 'one'), turn(2, 2, 'two'), turn(3, 3, 'three')];

// As it was stored: the later turn's line replaced turn 2's in the archive.
async function storedOutOfOrder(): Promise<{ archive: string; before: string }> {
  const { upsertTurn, dialogueFile } = await import('../../src/dialogue/store.js');
  const { session, conversation } = geminiWith([...first, later]);
  for (const stored of [...first, later]) await upsertTurn(session, conversation, stored);
  registry.sessions = [session];
  await mkdir(dirs.state, { recursive: true });
  await writeFile(path.join(dirs.state, 'registry.json'), '{"sessions":"as before"}\n');
  const archive = dialogueFile(session, conversation);
  return { archive, before: await readFile(archive, 'utf-8') };
}


const archivedTurns = (text: string) => text.trim().split('\n').map((line) => JSON.parse(line) as Turn)
  .map((t) => [t.index, t.user.text]).sort((a, b) => Number(a[0]) - Number(b[0]));

describe('migrateTurnNumbers', () => {
  it('numbers on from the last good one and gives the archive back the turn a repeat had replaced', async () => {
    const { archive } = await storedOutOfOrder();
    const { migrateTurnNumbers } = await import('../../src/sync/turn-number-migration.js');

    await migrateTurnNumbers();

    const expected = [[1, 'one'], [2, 'two'], [3, 'three'], [4, 'four (numbered 2 by the shrunk transcript)']];
    expect(registry.updates).toHaveLength(1);
    expect(registry.updates[0]!.patch.turns.map((t) => [t.index, t.user.text])).toEqual(expected);
    expect(archivedTurns(await readFile(archive, 'utf-8'))).toEqual(expected);
  });

  it('backs up the registry and the archive as they were before rewriting them', async () => {
    const { archive, before } = await storedOutOfOrder();
    const { migrateTurnNumbers } = await import('../../src/sync/turn-number-migration.js');

    const result = await migrateTurnNumbers(() => new Date('2026-12-10T08:00:00.000Z'));

    const dir = 'turn-numbers-v1-2026-12-10T08-00-00-000Z';
    expect(result.backup).toBe(path.join(dirs.state, 'backups', dir));
    const archiveCopy = path.join(dir, 'dialogue', path.relative(path.join(dirs.home, 'dialogue'), archive));
    expect((await backupFiles(dirs.backups)).sort()).toEqual([archiveCopy, path.join(dir, 'registry.json')].sort());
    expect(await readFile(path.join(dirs.state, 'backups', archiveCopy), 'utf-8')).toBe(before);
    expect(await readFile(path.join(dirs.state, 'backups', dir, 'registry.json'), 'utf-8')).toBe('{"sessions":"as before"}\n');
  });

  it('runs once: a later start rewrites nothing, even if out-of-order numbers show up again', async () => {
    const { archive } = await storedOutOfOrder();
    const { migrateTurnNumbers } = await import('../../src/sync/turn-number-migration.js');
    await migrateTurnNumbers();
    const afterFirst = await readFile(archive, 'utf-8');
    registry.updates = [];
    registry.sessions = [geminiWith([...first, later]).session];

    const second = await migrateTurnNumbers();

    expect(second.ran).toBe(false);
    expect(registry.updates).toEqual([]);
    expect(await readFile(archive, 'utf-8')).toBe(afterFirst);
    expect(JSON.parse(await readFile(path.join(dirs.state, 'turn-numbers-migration.json'), 'utf-8'))).toMatchObject({ version: 1, conversations: 1 });
  });

  it('a failure part-way leaves the archive as it was, logs its code, and tries again at the next start', async () => {
    const { archive, before } = await storedOutOfOrder();
    const { migrateTurnNumbers } = await import('../../src/sync/turn-number-migration.js');
    registry.failUpdate = true;

    const result = await migrateTurnNumbers();

    expect(result.failed).toBe(1);
    expect(await readFile(archive, 'utf-8')).toBe(before);
    expect(vi.mocked(console.error).mock.calls.some(([line]) => String(line).includes('turn_numbers_migration_failed'))).toBe(true);
    await expect(readFile(path.join(dirs.state, 'turn-numbers-migration.json'), 'utf-8')).rejects.toThrow();

    registry.failUpdate = false;
    const retry = await migrateTurnNumbers();
    expect(retry.conversations).toBe(1);
    expect(registry.updates).toHaveLength(1);
  });

  it('turns already in order are left alone and nothing is backed up', async () => {
    const { migrateTurnNumbers } = await import('../../src/sync/turn-number-migration.js');
    registry.sessions = [geminiWith([turn(1, 1, 'one'), turn(2, 2, 'two')]).session];

    const result = await migrateTurnNumbers();

    expect(registry.updates).toEqual([]);
    expect(result.backup).toBeNull();
    expect(await backupFiles(dirs.backups)).toEqual([]);
  });
});
