import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ManagedSession, Turn } from '../../src/records/types.js';
import { at, backupFiles, sessionWith, storedTurnsHome } from '../support/stored-conversation.js';

// At every start, stored turns are re-read with the current parser and the
// ones it now reads longer are rewritten — the archives about to change
// backed up first, and put back when a rewrite fails.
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
const parser = vi.hoisted(() => ({ turns: [] as Turn[], reads: 0 }));
vi.mock('../../src/runtimes/resolve.js', () => ({
  segmentRuntime: () => ({ parseTurns: async () => { parser.reads += 1; return parser.turns; } }),
}));

const turn = (index: number, reply: string): Turn => ({ index, user: { text: `q${index}`, at: at(index) }, assistant: { text: reply, at: at(index) } });
const stored = [turn(1, 'one'), turn(2, 'two, cut')];
const reread = [turn(1, 'one'), turn(2, 'two, cut short before and read whole now')];

const dirs = storedTurnsHome('turn-revisions-');
beforeEach(() => {
  vi.resetModules();
  registry.sessions = [];
  registry.updates = [];
  registry.failUpdate = false;
  parser.turns = reread;
  parser.reads = 0;
});

async function storedConversation(turns: Turn[] = stored, file?: string): Promise<{ archive: string; before: string }> {
  const { upsertTurns, dialogueFile } = await import('../../src/dialogue/store.js');
  const { session, conversation } = sessionWith(turns, file ? { file } : {});
  await upsertTurns(session, conversation, turns);
  registry.sessions = [session];
  const archive = dialogueFile(session, conversation);
  return { archive, before: await readFile(archive, 'utf-8') };
}

const replies = (text: string) => text.trim().split('\n').map((line) => JSON.parse(line) as Turn).map((t) => t.assistant.text);

describe('backfillRevisedTurns', () => {
  it('backs up the archive as it was, then writes the longer turn', async () => {
    const { archive, before } = await storedConversation();
    const { backfillRevisedTurns } = await import('../../src/sync/turns.js');

    const result = await backfillRevisedTurns(() => new Date('2026-12-10T08:00:00.000Z'));

    const dir = 'turn-revisions-2026-12-10T08-00-00-000Z';
    expect(result).toMatchObject({ turns: 1, conversations: 1, failed: 0, backup: path.join(dirs.backups, dir) });
    const copy = path.join(dir, 'dialogue', path.relative(path.join(dirs.home, 'dialogue'), archive));
    expect(await backupFiles(dirs.backups)).toEqual([copy]);
    expect(await readFile(path.join(dirs.backups, copy), 'utf-8')).toBe(before);
    expect(replies(await readFile(archive, 'utf-8'))).toEqual(['one', 'two, cut short before and read whole now']);
    expect(registry.updates).toHaveLength(1);
  });

  it('a failure part-way puts the archive back as it was and logs its code', async () => {
    const { archive, before } = await storedConversation();
    const { backfillRevisedTurns } = await import('../../src/sync/turns.js');
    registry.failUpdate = true;

    const result = await backfillRevisedTurns();

    expect(result).toMatchObject({ turns: 0, failed: 1 });
    expect(await readFile(archive, 'utf-8')).toBe(before);
    expect(vi.mocked(console.error).mock.calls.some(([line]) => String(line).includes('turn_revision_failed'))).toBe(true);
  });

  it('rewrites nothing when the backup cannot be made', async () => {
    const { archive, before } = await storedConversation();
    await mkdir(dirs.state, { recursive: true });
    await writeFile(dirs.backups, 'a file where the backups folder goes');
    const { backfillRevisedTurns } = await import('../../src/sync/turns.js');

    const result = await backfillRevisedTurns();

    expect(result).toMatchObject({ turns: 0, failed: 1 });
    expect(await readFile(archive, 'utf-8')).toBe(before);
    expect(registry.updates).toEqual([]);
    expect(vi.mocked(console.error).mock.calls.some(([line]) => String(line).includes('turn_revision_backup_failed'))).toBe(true);
  });

  it('with nothing to revise, writes nothing and makes no backup', async () => {
    const { archive, before } = await storedConversation(reread);
    const { backfillRevisedTurns } = await import('../../src/sync/turns.js');

    const result = await backfillRevisedTurns();

    expect(result).toMatchObject({ turns: 0, conversations: 0, backup: null });
    expect(await readFile(archive, 'utf-8')).toBe(before);
    expect(registry.updates).toEqual([]);
    await expect(readdir(dirs.backups)).rejects.toThrow();
  });

  it('keeps only the newest re-read backups and leaves other backups alone', async () => {
    await storedConversation();
    const old = [1, 2, 3, 4, 5, 6].map((day) => `turn-revisions-2026-12-0${day}T08-00-00-000Z`);
    for (const name of [...old, 'turn-numbers-v1-2026-12-01T08-00-00-000Z']) await mkdir(path.join(dirs.backups, name), { recursive: true });
    const { backfillRevisedTurns, TURN_REVISION_BACKUPS_KEPT } = await import('../../src/sync/turns.js');

    await backfillRevisedTurns(() => new Date('2026-12-10T08:00:00.000Z'));

    const kept = [...old, 'turn-revisions-2026-12-10T08-00-00-000Z'].slice(-TURN_REVISION_BACKUPS_KEPT);
    expect((await readdir(dirs.backups)).sort()).toEqual(['turn-numbers-v1-2026-12-01T08-00-00-000Z', ...kept].sort());
    expect(TURN_REVISION_BACKUPS_KEPT).toBe(5);
  });

  // Every start read every transcript again: 3 s on dev before it answered anyone (2026-12-25).
  it('reads a transcript again only once it, or the parser, has changed', async () => {
    const file = path.join(dirs.home, 'transcript.jsonl');
    await writeFile(file, 'as it was');
    await storedConversation(reread, file);
    const { backfillRevisedTurns } = await import('../../src/sync/turns.js');

    await backfillRevisedTurns();
    await backfillRevisedTurns();
    expect(parser.reads).toBe(1);

    await writeFile(file, 'gone on since');
    await backfillRevisedTurns();
    expect(parser.reads).toBe(2);

    const record = path.join(dirs.state, 'turn-rereads.json');
    await writeFile(record, JSON.stringify({ ...JSON.parse(await readFile(record, 'utf-8')), parser: 'an older one' }));
    await backfillRevisedTurns();
    expect(parser.reads).toBe(3);
  });

  it('a conversation whose rewrite failed is read again at the next start', async () => {
    const file = path.join(dirs.home, 'transcript.jsonl');
    await writeFile(file, 'as it was');
    await storedConversation(stored, file);
    const { backfillRevisedTurns } = await import('../../src/sync/turns.js');
    registry.failUpdate = true;
    expect(await backfillRevisedTurns()).toMatchObject({ failed: 1 });
    registry.failUpdate = false;
    expect(await backfillRevisedTurns()).toMatchObject({ turns: 1, failed: 0 });
  });
});
